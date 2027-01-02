import { randomUUID } from 'node:crypto';

export class checklistItem {
    constructor(description) {this.description=description;this.completed=false;}
}
// Each goal added, completed or removed is told as a `goal` fact ({ op, name, target, error }) to `events`
// (src/utils/facts.js), when there is one. One that could not be completed says why in `error`.
export class Goals {
    constructor({events=null}={}) {this.goals=[];this.events=events;}
    addGoal(name,goal_description='',priority=1,check_list=[],target=null) {
        const existing=this.getGoal(name);
        if(existing&&existing.status!=='completed') return existing;
        const goal={id:randomUUID(),name,goal_description,priority,check_list,status:'active',target};
        this.goals.push(goal);this.events?.tell('goal',{op:'add',name,target});return goal;
    }
    setPriority(name,priority) {const goal=this.getGoal(name);if(goal) goal.priority=priority;}
    removeGoal(name) {this.events?.tell('goal',{op:'remove',name});this.goals=this.goals.filter(g=>g.name!==name&&g.id!==name);}
    listGoals() {return this.goals;}
    /** The goal with this id or name. A name can be given again once its goal is done: then the open one is meant, or else the latest. */
    getGoal(name) {
        const named=this.goals.filter(g=>g.name===name);
        return this.goals.find(g=>g.id===name)??named.findLast(g=>g.status!=='completed')??named.at(-1);
    }
    /** What to say of a name that no goal has. */
    notAGoal(name) {
        const open=this.active().map(g=>`"${g.name}"`);
        return `Unknown goal: ${name}. ${open.length?`Your open goals: ${open.join(', ')}.`:'You have no open goal.'}`;
    }
    complete(name,bot) {
        const goal=this.getGoal(name),target=goal?.target??null;
        try {
            if(!goal) throw new Error(this.notAGoal(name));
            if(target) {
                const held=bot?.inventory?.items().filter(i=>i.name===target.item).reduce((n,i)=>n+i.count,0)||0;
                if(held<target.count) throw new Error(`Goal needs ${target.count} ${target.item}; inventory has ${held}`);
            }
        } catch(error) {this.events?.tell('goal',{op:'complete',name,target,error:error.message});throw error;}
        goal.status='completed';this.events?.tell('goal',{op:'complete',name:goal.name,target});return goal;
    }
    active() {return this.goals.filter(g=>g.status==='active');}
    listFormattedGoal(name) {
        const g=this.getGoal(name);
        return g?`${g.name} (${g.status}, priority ${g.priority}): ${g.goal_description}\n${g.check_list.map(i=>`[${i.completed?'x':' '}] ${i.description}`).join('\n')}`:`Goal '${name}' not found.`;
    }
    listFormattedGoals() {return [...this.goals].sort((a,b)=>b.priority-a.priority).map(g=>this.listFormattedGoal(g.id)).join('\n')||'No current goals.';}
    markChecklistItem(name,description,completed=true) {
        const item=this.getGoal(name)?.check_list.find(i=>i.description===description);
        if(item) {item.completed=completed;return true;}return false;
    }
    toJSON() {return structuredClone(this.goals);}
    restore(goals) {
        if(!Array.isArray(goals)) return;
        this.goals=goals.filter(g=>g&&typeof g.name==='string').slice(-100).map(g=>({...g,id:g.id||randomUUID(),
            status:g.status==='completed'?'completed':'active',priority:Number.isFinite(g.priority)?g.priority:1,
            target:g.target&&typeof g.target.item==='string'&&Number.isSafeInteger(g.target.count)&&g.target.count>0?g.target:null,
            check_list:Array.isArray(g.check_list)?g.check_list.filter(i=>i&&typeof i.description==='string'):[]}));
    }
}
