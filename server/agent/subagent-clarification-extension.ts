import type { InlineExtension } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { taskAllowsClarification } from "../../features/chat/shared/composer-plugins";
import { PLAN_MODE_QUESTION_TOOL } from "../../features/chat/shared/plan-mode";
import { isRemotePrompt } from "../../features/remote-access/server/action-scope";
import { invalidateSessionListCache } from "../../features/sessions/server/session-reader";
import { clarificationRuntime } from "./clarification-runtime";

export const EUREKA_SUBAGENT_CLARIFICATION_EXTENSION: InlineExtension = {
  name: "eureka-subagent-clarification",
  hidden: true,
  factory: (pi) => {
    pi.registerTool({
      name: PLAN_MODE_QUESTION_TOOL,
      label: "Request user input",
      defaultActive: false,
      executionMode: "sequential",
      description: "Ask one to four material clarification questions with 2 to 4 choices each. The user answers inside Eureka before the task continues.",
      promptSnippet: "Clarify missing requirements with selectable choices when this task permits user input",
      promptGuidelines: [
        "First use available context. Ask only when missing information materially changes the result. Do not repeat questions already answered.",
        "Ask 1 to 4 focused questions at a time. Each question needs 2 to 4 choices and may be single-select or multi-select.",
        "After calling request_user_input, stop and wait for the user's response.",
      ],
      parameters: Type.Object({
        title: Type.Optional(Type.String({ description: "Short question title (legacy single-question form)" })),
        question: Type.Optional(Type.String({ description: "One clarification question (legacy single-question form)" })),
        options: Type.Optional(Type.Array(Type.Object({
          id: Type.String({ description: "Stable short option id" }),
          label: Type.String({ description: "Option label" }),
          description: Type.String({ description: "Short impact or trade-off" }),
        }), { minItems: 2, maxItems: 4 })),
        questions: Type.Optional(Type.Array(Type.Object({
          title: Type.String({ description: "Short question title" }),
          question: Type.String({ description: "One focused clarification question" }),
          multiSelect: Type.Optional(Type.Boolean({ description: "Set true when multiple options can be selected together" })),
          options: Type.Array(Type.Object({
            id: Type.String({ description: "Stable short option id" }),
            label: Type.String({ description: "Option label" }),
            description: Type.String({ description: "Short impact or trade-off" }),
          }), { minItems: 2, maxItems: 4 }),
        }), { minItems: 1, maxItems: 4 })),
      }),
      execute: async (toolCallId, params, _signal, _onUpdate, ctx) => {
        const rawQuestions = params.questions ?? (params.question && params.options ? [{
          title: params.title ?? params.question,
          question: params.question,
          multiSelect: false,
          options: params.options,
        }] : []);
        const questions = rawQuestions.map((item) => ({
          title: item.title.trim(),
          question: item.question.trim(),
          multiSelect: item.multiSelect === true,
          options: item.options.map((option) => ({
            id: option.id.trim(),
            label: option.label.trim(),
            description: option.description.trim(),
          })),
        }));
        const valid = questions.length >= 1 && questions.length <= 4
          && questions.every((item) => item.title.length > 0 && item.question.length > 0
            && item.options.length >= 2 && item.options.length <= 4
            && item.options.every((option) => option.id && option.label && option.description)
            && new Set(item.options.map((option) => option.id)).size === item.options.length);
        if (!valid) {
          return { content: [{ type: "text" as const, text: "Provide 1 to 4 non-empty questions, each with 2 to 4 choices with unique ids, labels, and descriptions." }], details: { accepted: false } };
        }
        const runtime = clarificationRuntime(ctx.sessionManager);
        if (!runtime) throw new Error("问题澄清运行时尚未就绪");
        runtime.ask(toolCallId, questions);
        invalidateSessionListCache();
        return {
          content: [{ type: "text" as const, text: "Questions are displayed in Eureka. Execution is paused until the user answers. Do not open a browser or ask again in prose." }],
          details: { accepted: true, groupId: toolCallId },
          terminate: true,
        };
      },
    });

    pi.on("tool_call", (event, ctx) => {
      const runtime = clarificationRuntime(ctx.sessionManager);
      if (runtime?.pauseRequested || runtime?.blocked) {
        return { block: true, reason: "请先回答或取消当前澄清问题。", terminate: true };
      }
      if (event.toolName === PLAN_MODE_QUESTION_TOOL) {
        try {
          if (!runtime?.allowed || !runtime.task || !taskAllowsClarification(ctx.cwd, ctx.sessionManager.getSessionId(), runtime.task)) {
            return { block: true, reason: "当前任务未开放问题澄清。", terminate: true };
          }
        } catch (error) {
          return { block: true, reason: error instanceof Error ? error.message : "澄清权限已变化", terminate: true };
        }
      }
      return undefined;
    });

    pi.on("before_agent_start", (event, ctx) => {
      const active = pi.getActiveTools().filter((name) => name !== PLAN_MODE_QUESTION_TOOL);
      const runtime = clarificationRuntime(ctx.sessionManager);
      const canClarify = event.messageType === "user"
        && active.length > 0
        && !isRemotePrompt(ctx.sessionManager)
        && Boolean(runtime?.task && taskAllowsClarification(ctx.cwd, ctx.sessionManager.getSessionId(), runtime.task));
      if (runtime) runtime.allowed = canClarify;
      pi.setActiveTools(canClarify ? [...active, PLAN_MODE_QUESTION_TOOL] : active);
      if (canClarify) {
        return {
          message: {
            customType: "eureka-clarification-framing",
            display: false,
            content: "[EUREKA USER INPUT] For this task only, request_user_input is available. Use existing context first. Ask a compact group only when missing information materially changes the result. Never invent business choices. After asking, wait for the user. A skipped answer supplies no business assumption. On continuation, reuse the existing business session and scope; do not create or reset them merely because clarification occurred.",
          },
        };
      }
      if (active.length > 0) {
        return {
          message: {
            customType: "eureka-clarification-framing",
            display: false,
            content: "[EUREKA USER INPUT OFF] request_user_input is unavailable for this task. Any earlier task's permission to display clarification cards no longer applies.",
          },
        };
      }
      return undefined;
    });
  },
};
