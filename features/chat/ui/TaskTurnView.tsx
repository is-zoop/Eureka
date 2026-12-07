"use client";
import { GeneratedImageResult, generatedImageId } from "./GeneratedImageResult";

import { useEffect, useId, useState, type ReactNode, type Ref } from "react";
import { ListTreeIcon } from "lucide-react";
import { useI18n } from "@/hooks/useI18n";
import { copyText } from "@/lib/clipboard";
import type { ToolResultMessage } from "@/lib/types";
import type { TaskPhase, TaskTurnStatus, TaskTurnView as TaskTurnData } from "@/features/chat/shared/task-phases";
import { ProcessBlockView } from "./MessageView";
import { AgentActivityIndicator } from "./AgentActivity";
import type { AgentPhase } from "@/features/chat/client/useAgentSession";
import { Collapse } from "../../../components/content/Collapse";
import { TaskProcessList } from "./TaskProcessList";
import { CopyFeedbackIcon } from "@/features/workspace/ui/CopyFeedbackIcon";
import { LabelTooltip } from "@/features/workspace/ui/LabelTooltip";

export function phaseExpanded(status: TaskTurnStatus, choice?: { status: TaskTurnStatus; expanded: boolean }): boolean {
  return choice?.status === status ? choice.expanded : status !== "completed";
}

function PhaseArrow({ expanded }: { expanded: boolean }) {
  return <span className="task-phase-leading" aria-hidden="true"><span className="task-phase-arrow">
    <svg width="10" height="10" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"
      style={{ display: "block", transform: expanded ? "rotate(90deg)" : undefined }}>
      <polyline points="4.5 3 7.5 6 4.5 9" />
    </svg>
  </span></span>;
}

function SubagentCopyReply({ text }: { text: string }) {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);
  const label = t(copied ? "i18n.copied" : "i18n.copyMessage");
  return <LabelTooltip content={label}>
    <button type="button" className="subagent-reply-action" aria-label={label}
      onClick={() => void copyText(text).then(() => setCopied(true), () => setCopied(false))}>
      <CopyFeedbackIcon copied={copied} size={14} />
    </button>
  </LabelTooltip>;
}

export function TaskTurnView({ turn, toolResults, runningToolIds, agentPhase, cwd, onOpenFile, sessionId, modelNames, phaseRef, renderExtras, turnId, continuation = false, archived = false, subagentReply }: {
  turn: TaskTurnData;
  toolResults: Map<string, ToolResultMessage>;
  runningToolIds?: ReadonlySet<string>;
  agentPhase?: AgentPhase;
  cwd?: string;
  onOpenFile?: (path: string) => void;
  sessionId?: string;
  modelNames?: Record<string, string>;
  phaseRef?: (phase: TaskPhase) => Ref<HTMLDivElement> | undefined;
  renderExtras?: (phase: TaskPhase) => ReactNode;
  turnId?: string;
  continuation?: boolean;
  archived?: boolean;
  subagentReply?: { content?: ReactNode; text?: string; metadata?: ReactNode };
}) {
  const { t } = useI18n();
  const [outerChoice, setOuterChoice] = useState<{ status: TaskTurnStatus; expanded: boolean }>();
  const [choices, setChoices] = useState<Record<string, { status: TaskTurnStatus; expanded: boolean }>>({});
  const processId = useId();
  const statusSignature = turn.phases.map((phase) => phase.id + ":" + phase.status).join("|");
  useEffect(() => {
    setChoices((current) => Object.fromEntries(Object.entries(current).filter(([id, choice]) => turn.phases.some((phase) => phase.id === id && phase.status === choice.status))));
  // Counts and token deltas should not reset a user's explicit fold choice.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [statusSignature]);
  useEffect(() => { setOuterChoice(undefined); }, [turn.status]);
  const completed = turn.status === "completed" || (continuation && turn.status === "incomplete");
  const foldable = completed || archived;
  const outerStatus = foldable ? "completed" : turn.status;
  const outerExpanded = subagentReply ? outerChoice?.expanded === true : !foldable || phaseExpanded(outerStatus, outerChoice);
  const toolCallCount = turn.phases.reduce((count, phase) => count + phase.toolCallCount, 0);
  const common = { toolResults, runningToolIds, cwd, onOpenFile, sessionId, modelNames };
  const imageIds = [...new Set(turn.phases.flatMap(phase => [...phase.summary, ...phase.items]).flatMap(ref => {
    if (ref.block.type !== "toolCall") return [];
    const result = toolResults.get(ref.block.toolCallId);
    const id = !result?.isError ? generatedImageId(ref.block.toolName, result?.details) : undefined;
    return id ? [id] : [];
  }))];

  const status = !completed && turn.status !== "running" && <p className="task-turn-status" role={turn.status === "failed" ? "alert" : "status"}>{t("taskPhase." + turn.status)}</p>;
  const toggleProcess = () => setOuterChoice({ status: outerStatus, expanded: !outerExpanded });
  const hasProcess = subagentReply
    ? turn.phases.some(phase => phase.summary.length > 0 || phase.items.length > 0)
    : turn.phases.length > 0;
  const renderPhases = () => turn.phases.map((phase, phaseIndex) => {
      const expanded = phaseExpanded(phase.status, choices[phase.id]);
      const running = phase.status === "running";
      const waiting = running && phaseIndex === turn.phases.length - 1 && (agentPhase?.kind === "waiting_model" || agentPhase?.kind === "waiting_user");
      return <div className="task-phase" data-status={phase.status} key={phase.id} ref={phaseRef?.(phase)}>
        <div className="task-phase-description">
          {phase.summary.length > 0 ? phase.summary.map((ref) => <ProcessBlockView key={(ref.source.entryId ?? ref.source.messageIndex) + ":" + ref.blockIndex} reference={ref} {...common} />)
            : <p>{t(phase.fallbackKey)}</p>}
        </div>
        <button type="button" className="task-phase-toggle" aria-expanded={expanded}
          onClick={() => setChoices((current) => ({ ...current, [phase.id]: { status: phase.status, expanded: !expanded } }))}>
          <PhaseArrow expanded={expanded} />
          <span className="task-phase-heading">
            <span className="task-phase-status">{waiting ? <><AgentActivityIndicator /><span className="task-phase-status-text">{t(agentPhase?.kind === "waiting_user" ? "taskPhase.waiting_input" : "chat.waitingModel")}</span></> : t("taskPhase." + phase.status)}</span>
            {phase.toolCallCount > 0 && <span className="task-phase-count">· {t("taskPhase.toolCount", { count: phase.toolCallCount })}</span>}
            {phase.thinkingCount > 0 && <span className="task-phase-count">· {t("taskPhase.thinkingCount", { count: phase.thinkingCount })}</span>}
          </span>
        </button>
        <Collapse open={expanded}>{() => <div className="task-phase-body">
          {phase.items.length > 0 && <TaskProcessList running={running}>
            {phase.items.map((ref) => <ProcessBlockView key={(ref.source.entryId ?? ref.source.messageIndex) + ":" + ref.blockIndex} reference={ref} {...common} />)}
          </TaskProcessList>}
          {renderExtras?.(phase)}
        </div>}</Collapse>
      </div>;
    });

  return <div className={subagentReply ? "task-turn-view subagent-turn-process" : "task-turn-view"} data-status={turn.status} data-turn-id={turnId}>
    {subagentReply ? <>
      <div className="subagent-reply-line" data-has-content={Boolean(subagentReply.content || status)}>
        {(subagentReply.content || status) && <div className="subagent-reply-message">{subagentReply.content || status}</div>}
        {(hasProcess || subagentReply.text) && <div className="subagent-reply-actions">
          {hasProcess && <LabelTooltip content={t("chat.processDetails")}>
            <button type="button" className="subagent-reply-action" aria-label={t("chat.processDetails")}
              aria-expanded={outerExpanded} aria-controls={processId} onClick={toggleProcess}>
              <ListTreeIcon size={14} strokeWidth={1.75} aria-hidden="true" />
            </button>
          </LabelTooltip>}
          {subagentReply.text && <SubagentCopyReply text={subagentReply.text} />}
        </div>}
      </div>
      {subagentReply.content && status}
      {hasProcess && <div id={processId} className="subagent-reply-process-content">
        <Collapse open={outerExpanded}>{() => <div className="subagent-reply-phases">
          {renderPhases()}
          {subagentReply.metadata}
        </div>}</Collapse>
      </div>}
    </> : <>
      {foldable && hasProcess && <button type="button" className="task-phase-toggle" aria-expanded={outerExpanded} onClick={toggleProcess}>
        <PhaseArrow expanded={outerExpanded} />
        <span className="task-phase-heading">
          <span>{t("chat.processDetails")}</span>
          <span className="task-phase-count">· {t("taskPhase.stageCount", { count: turn.phases.length })}</span>
          {toolCallCount > 0 && <span className="task-phase-count">· {t("taskPhase.toolCount", { count: toolCallCount })}</span>}
        </span>
      </button>}
      {status}
      <Collapse open={outerExpanded}>{renderPhases}</Collapse>
    </>}
    {imageIds.map(id => <GeneratedImageResult key={id} id={id}/>)}
  </div>;
}
