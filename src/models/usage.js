import { AsyncLocalStorage } from 'node:async_hooks';
import { existsSync, readFileSync, writeFileSync, mkdirSync, renameSync } from 'node:fs';
import path from 'node:path';
import { callModel } from './model_call.js';

const roles=new AsyncLocalStorage();
const requests=new AsyncLocalStorage();
export function normalizeUsage(response={}) {
    const u=response.usage||response.usageMetadata||{};
    const cached=u.prompt_tokens_details?.cached_tokens??u.input_tokens_details?.cached_tokens??u.cache_read_input_tokens??u.cachedContentTokenCount??0;
    const write=u.cache_creation_input_tokens??u.input_tokens_details?.cache_write_tokens??0;
    const input=(u.prompt_tokens??u.input_tokens??u.promptTokens??u.promptTokenCount??response.prompt_eval_count??0)+
        (u.cache_read_input_tokens!==undefined||u.cache_creation_input_tokens!==undefined?cached+write:0);
    const output=u.completion_tokens??u.output_tokens??u.completionTokens??u.candidatesTokenCount??response.eval_count??0;
    const valid=n=>Number.isFinite(n)&&n>=0?n:0;
    // written: input tokens written to a prompt cache (Claude), which cost more than plain input.
    return {input:valid(input),output:valid(output),cached:Math.min(valid(input),valid(cached)),
        written:Math.min(Math.max(valid(input)-valid(cached),0),valid(write)),cost:Number.isFinite(u.cost)&&u.cost>=0?u.cost:null};
}
/** What can be limited, as in the setting `usage_budget`. */
export const LIMITS=['usd_per_session','usd_per_day','tokens_per_hour'];
/** A `usage_budget` setting, once each limit in it is a number or left out. */
export function checkedBudget(config) {
    for(const key of LIMITS)
        if(config?.[key]!=null&&(!Number.isFinite(config[key])||config[key]<0)) throw new Error(`Invalid usage_budget.${key}`);
    return config||{};
}
/**
 * Whether the provider turned a request away before any model ran (a rate limit, a bad request, a wrong key). A tool
 * call that the host could not read (Groq) is refused too, but the model wrote it first.
 */
function turnedAway(error) {
    if([error?.error?.error?.code,error?.error?.code,error?.code].includes('tool_use_failed')) return false;
    const status=error?.status??error?.statusCode??error?.response?.status??error?.code;
    return Number.isInteger(status)&&status>=400&&status<500&&status!==408;
}
// What a request fails with when no connection to the provider could be made.
const NO_CONNECTION=new Set(['ECONNREFUSED','ENOTFOUND','EAI_AGAIN','EHOSTUNREACH','ENETUNREACH','UND_ERR_CONNECT_TIMEOUT']);
/** Whether a request never got to the provider. A client's error can hold the network's own one as its cause. */
function neverSent(error,depth=0) {return Boolean(error)&&depth<5&&(NO_CONNECTION.has(error.code)||neverSent(error.cause,depth+1));}
/**
 * What one model's requests are known to come to: the dearest finished one's cost and tokens, each null until a
 * reply gives it. A request that gave no figures of its own (cancelled, failed, or a reply that left them out) is
 * charged that much, which is on the careful side. One that comes before anything is known waits in `open`, and is
 * charged when a reply says.
 */
class KnownRates {
    // `unpriced`: its replies that gave no price while none was known, of this run and of today. They are counted apart
    // from `open`, which forgets what no limit measures: the day's count is saved, and a restart may bring a limit.
    constructor() {this.cost=null;this.tokens=null;this.open=[];this.unpriced={run:0,day:0};}
    learn({cost,tokens}) {
        if(cost!=null) {this.cost=Math.max(this.cost??0,cost);this.unpriced={run:0,day:0};}
        if(tokens!=null) this.tokens=Math.max(this.tokens??0,tokens);
    }
}
export class UsageMeter {
    // agent: the agent whose models are metered, whose modules stand round each request (MODEL_CALL, points.js).
    constructor(config={}, {now=Date.now,file=null,agent=null}={}) {
        this.config=checkedBudget(config);this.now=now;this.file=file;this.agent=agent;this.sessionCost=0;this.calls=0;this.events=[];this.byRole={};this.instrumented=new WeakSet();
        this.rates=new Map();
        this.day=this.dayKey();this.dayCost=0;
        this.earlierUnpriced=0; // today's replies without a price from before the bot was started, whoever's they were
        this.unsaved=false; // whether the last save failed: that is warned of once, until one works again
        if(file&&existsSync(file)) {
            try {const saved=JSON.parse(readFileSync(file,'utf8'));if(saved.day===this.day) {this.dayCost=saved.dayCost||0;this.earlierUnpriced=saved.dayUnpriced||0;}this.events=(saved.events||[]).filter(e=>now()-e.at<3600000);}
            catch(error) {console.warn('Usage state could not be restored:',error.message);}
        }
    }
    /** The replies whose cost is not known, because their model has never given a price: in this run, and today. */
    get unpricedCalls() {return [...this.rates.values()].reduce((n,rates)=>n+rates.unpriced.run,0);}
    get dayUnpriced() {return [...this.rates.values()].reduce((n,rates)=>n+rates.unpriced.day,this.earlierUnpriced);}
    dayKey() {return new Date(this.now()).toLocaleDateString('en-CA');}
    refresh() {
        if(this.day!==this.dayKey()) {
            this.day=this.dayKey();this.dayCost=0;this.earlierUnpriced=0;
            for(const rates of this.rates.values()) rates.unpriced.day=0;
        }
        this.events=this.events.filter(e=>this.now()-e.at<3600000);
    }
    assertAvailable() {
        this.refresh();
        const c=this.config;
        if((this.unpricedCalls&&c.usd_per_session!=null)||(this.dayUnpriced&&c.usd_per_day!=null))
            throw Object.assign(new Error('USD budget cannot be enforced: configure model pricing or use a token budget.'),{code:'budget_unpriced'});
        if(c.tokens_per_hour!=null&&this.events.some(e=>e.unknownTokens))
            throw Object.assign(new Error('Token budget cannot be enforced because a provider did not report token counts.'),{code:'budget_unmetered'});
        const exceeded=(c.usd_per_session!=null&&this.sessionCost>=c.usd_per_session)||
            (c.usd_per_day!=null&&this.dayCost>=c.usd_per_day)||
            (c.tokens_per_hour!=null&&this.events.reduce((n,e)=>n+e.tokens,0)>=c.tokens_per_hour);
        if(exceeded) throw Object.assign(new Error('Model usage budget reached; raise the configured limit or wait for its window to reset.'),{code:'budget_exhausted'});
    }
    /** Takes a whole `usage_budget` setting while the bot runs. */
    setBudget(config) {this.config=checkedBudget(config);}
    /**
     * Leaves behind what earlier models never gave a price for, once the models or their prices are others: no reply to
     * come can settle it. As a restart does, it clears the run's limit and keeps the day's.
     */
    leaveUnpriced() {
        this.earlierUnpriced=this.dayUnpriced;
        for(const rates of this.rates.values()) rates.unpriced={run:0,day:0};
    }
    // `model`: whose request it was (its role, when left out). `error`: what it failed with, when it gave no reply.
    record(response,role='text',pricing=null,latencyMs=0,{model=role,error=null}={}) {
        this.refresh();
        // A router (OpenRouter) answers with an error in place of a reply when the host it asked fails.
        if(!response.usage) error??=response.error??response.choices?.[0]?.error;
        const usage=normalizeUsage(response);
        const reported=Boolean(response.usage||response.usageMetadata||response.prompt_eval_count!==undefined||response.eval_count!==undefined);
        if(usage.cost==null&&pricing&&reported) {
            // Cache writes are priced as plain input unless cache_write_per_million says otherwise.
            const input=pricing.input_per_million,output=pricing.output_per_million,cached=pricing.cached_input_per_million??input;
            const written=pricing.cache_write_per_million??input;
            if([input,output,cached,written].every(n=>Number.isFinite(n)&&n>=0))
                usage.cost=((usage.input-usage.cached-usage.written)*input+usage.cached*cached+usage.written*written+usage.output*output)/1000000;
        }
        this.calls++;
        const u=response.usage||response.usageMetadata||{};
        const counted=[u.input_tokens,u.prompt_tokens,u.promptTokens,u.promptTokenCount,response.prompt_eval_count,u.output_tokens,u.completion_tokens,u.candidatesTokenCount,response.eval_count].some(Number.isFinite);
        const free=turnedAway(error)||neverSent(error);
        const event={at:this.now(),tokens:usage.input+usage.output,unknownTokens:false};this.events.push(event);
        const totals=this.byRole[role]||={calls:0,input:0,output:0,cached:0,written:0,cost:0,latencyMs:0,pricedCalls:0};
        totals.calls++;for(const key of ['input','output','cached','written']) totals[key]+=usage[key];
        totals.pricedCalls+=Number(usage.cost!=null);totals.latencyMs+=latencyMs;
        this.charge({event,totals,day:this.day,replied:!error},{cost:usage.cost??(free?0:null),tokens:counted||free?event.tokens:null},model);
        if(this.file) {
            // Keeps the day's and the hour's use for a restart. A disk that takes no more costs that record and nothing else.
            try {
                mkdirSync(path.dirname(this.file),{recursive:true});
                const tmp=`${this.file}.${process.pid}.tmp`;
                writeFileSync(tmp,JSON.stringify({day:this.day,dayCost:this.dayCost,dayUnpriced:this.dayUnpriced,events:this.events}));renameSync(tmp,this.file);
                this.unsaved=false;
            } catch(error) {
                if(!this.unsaved) console.warn('Usage could not be saved, so a restart would forget it:',error.message);
                this.unsaved=true;
            }
        }
        return usage;
    }
    // Puts what a request came to on the books, and settles what its model's earlier requests left open. What it
    // didn't say is estimated (KnownRates). Only a reply can leave a budget unmeasurable, while its model has never
    // given the figure: a request that was given up on says nothing about whether the model has a price.
    charge(call,{cost,tokens},model) {
        if(!this.rates.has(model)) this.rates.set(model,new KnownRates());
        const rates=this.rates.get(model);
        if(call.replied) rates.learn({cost,tokens});
        if(cost!=null) this.addCost(call,cost);
        const owes={call,cost:cost==null,tokens:tokens==null};
        if(owes.cost&&call.replied&&rates.cost==null) {rates.unpriced.run++;rates.unpriced.day++;}
        if(owes.tokens) call.event.unknownTokens=call.replied;
        rates.open.push(owes);
        for(const open of rates.open) {
            if(open.cost&&rates.cost!=null) {open.cost=false;this.addCost(open.call,rates.cost);}
            if(open.tokens&&rates.tokens!=null) {open.tokens=false;open.call.event.tokens=rates.tokens;open.call.event.unknownTokens=false;}
        }
        // Only what a limit measures is worth waiting for: a model that never gives a price would fill the list.
        const {usd_per_session,usd_per_day,tokens_per_hour}=this.config;
        const usd=usd_per_session!=null||usd_per_day!=null;
        rates.open=rates.open.filter(open=>(open.cost&&usd)||(open.tokens&&tokens_per_hour!=null));
    }
    addCost({totals,day},cost) {this.sessionCost+=cost;totals.cost+=cost;if(day===this.day) this.dayCost+=cost;}
    run(role,fn) {return roles.run(role,fn);}
    // A plain completion or a picture request goes out through MODEL_CALL, as a request of the role it runs under. An
    // embedding is no question put to a model.
    send(model,key,send,[turns,system]) {
        if(key.startsWith('embed')) return send();
        return callModel(this.agent,{role:roles.getStore()||'text',kind:'text',model,system:system??'',tools:[],messages:Array.isArray(turns)?turns:[]},send);
    }
    snapshot() {this.refresh();return {calls:this.calls,session_cost_usd:this.sessionCost,day_cost_usd:this.dayCost,
        tokens_last_hour:this.events.reduce((n,e)=>n+e.tokens,0),unmetered_calls:this.events.filter(e=>e.unknownTokens).length,
        unpriced_calls:this.unpricedCalls,roles:structuredClone(this.byRole)};}
    instrument(model,pricing=null) {
        if(!model||this.instrumented.has(model)) return model;
        this.instrumented.add(model);
        for(const key of ['sendRequest','sendVisionRequest','embed','embedMany']) {
            const original=model[key];if(typeof original!=='function') continue;
            const meter=this;
            model[key]=async function(...args) {
                // A provider method may call another instrumented method on itself (sendVisionRequest ->
                // sendRequest). The outer request is already being metered, so do not count it again. Only the
                // same model's request, while it runs: another model's request, or one started from a timer the
                // request set, is metered on its own.
                const current=requests.getStore();
                if(current?.model===model&&current.running) return await original.apply(this,args);
                meter.assertAvailable();
                const request={model,running:true,recorded:false};
                return await requests.run(request,async()=>{
                    const start=meter.now();
                    try {
                        const result=await meter.send(model,key,()=>original.apply(this,args),args);
                        if(!request.recorded) meter.record(result&&typeof result==='object'?result:{},roles.getStore()||'text',pricing,meter.now()-start,{model});
                        return result;
                    } catch(error) {
                        if(!request.recorded&&!String(error?.code||'').startsWith('budget_')) meter.record({},roles.getStore()||'text',pricing,meter.now()-start,{model,error});
                        throw error;
                    } finally {
                        request.running=false;
                    }
                });
            };
        }
        const targets=[[model,'send'],[model,'sendToolRequest'],[model.openai?.chat?.completions,'create'],[model.groq?.chat?.completions,'create'],
            [model.client?.chat?.completions,'create'],[model.vllm?.chat?.completions,'create'],
            [model.anthropic?.messages,'create'],[model.genAI?.models,'generateContent'],[model.huggingface,'chatCompletion'],
            [model.openai?.responses,'create'],[model.client?.chat,'complete']];
        for(const [target,key] of targets) {
            const original=target?.[key];if(typeof original!=='function') continue;
            const meter=this;
            target[key]=async function(...args) {
                meter.assertAvailable();const start=meter.now();
                // A call recorded here is the call of this model's running request, if there is one, so that
                // request does not record it again.
                const record=(response,error=null)=>{
                    meter.record(response,roles.getStore()||'text',pricing,meter.now()-start,{model,error});
                    const request=requests.getStore();
                    if(request?.model===model&&request.running) request.recorded=true;
                };
                let response;
                try {
                    response=await original.apply(this,args);
                } catch(error) {
                    if(!String(error?.code||'').startsWith('budget_')) record({},error);
                    throw error;
                }
                record(response);return response;
            };
        }
        return model;
    }
}
