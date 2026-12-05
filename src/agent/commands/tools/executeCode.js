import BaseTool from "../base_tool.js";
import CommandProperty from "../property.js";
import settings from "../../settings.js";
import { ExecutorCodeAgent } from "../../agents/executor.js";

class ExecuteCodeTool extends BaseTool {
    constructor() {
        super(
            "executeCode",
            "Write and execute custom code using available skills and augments. Useful for complex operations and bounded repetitive construction, such as placing many blocks for a floor or wall even when individual placement tools exist. Specify bounds, block states, openings and protected areas; inspect the resulting structure.",
            [
                new CommandProperty("task", "A detailed description of what the code should accomplish.", "string", true),
                new CommandProperty("context", "Additional context about the current situation (optional).", "string", false)
            ]
        );
    }

    async execute(agent, task, context) {
        if (!settings.allow_insecure_coding) {
            return "executeCode is disabled. Enable with allow_insecure_coding=true in settings.js";
        }

        const executor = new ExecutorCodeAgent(agent);
        return await executor.executeTask(task, context || '');
    }
}

export default ExecuteCodeTool;
