import { useState } from "react";
import type { Task, TaskStatus, ToolCallRecord } from "@jarvis/core";

const ACTIVE_STATUSES: TaskStatus[] = [
  "pending",
  "planning",
  "running",
  "waiting",
  "waiting_for_user",
  "blocked",
  "reviewing",
  "verifying",
];

const STATUS_CLASS: Record<TaskStatus, string> = {
  pending: "status-pending",
  planning: "status-running",
  running: "status-running",
  waiting: "status-pending",
  waiting_for_user: "status-pending",
  blocked: "status-failed",
  reviewing: "status-running",
  verifying: "status-running",
  completed: "status-completed",
  failed: "status-failed",
  cancelled: "status-pending",
};

function duration(call: ToolCallRecord): string {
  if (!call.startedAt || !call.completedAt) return "";
  const ms = new Date(call.completedAt).getTime() - new Date(call.startedAt).getTime();
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${ms}ms`;
}

function ToolCallRow({ call }: { call: ToolCallRecord }) {
  const [open, setOpen] = useState(false);
  const failed = call.status === "failed";

  return (
    <div className="toolcall">
      <button type="button" className="toolcall-head" onClick={() => setOpen(!open)}>
        <span className={`toolcall-mark ${failed ? "toolcall-failed" : call.status === "completed" ? "toolcall-ok" : "toolcall-running"}`}>
          {failed ? "✗" : call.status === "completed" ? "✓" : "·"}
        </span>
        <span className="toolcall-name">{call.capabilityId}</span>
        <span className="toolcall-time">{duration(call)}</span>
      </button>
      {open && (
        <div className="toolcall-detail">
          <div className="toolcall-label">input</div>
          <pre className="toolcall-json">{JSON.stringify(call.input, null, 2)}</pre>
          {call.error !== undefined && (
            <>
              <div className="toolcall-label">error</div>
              <pre className="toolcall-json toolcall-json-error">{call.error}</pre>
            </>
          )}
          {call.output !== undefined && (
            <>
              <div className="toolcall-label">output</div>
              <pre className="toolcall-json">{JSON.stringify(call.output, null, 2).slice(0, 2000)}</pre>
            </>
          )}
        </div>
      )}
    </div>
  );
}

function TaskRow({ task }: { task: Task }) {
  const [open, setOpen] = useState(false);
  const toolCount = task.toolCalls.length;

  return (
    <div className={`task-row ${open ? "task-row-open" : ""}`}>
      <button type="button" className="task-row-button" onClick={() => setOpen(!open)} aria-expanded={open}>
        <span className={`status-pill ${STATUS_CLASS[task.status]}`}>{task.status.replace(/_/g, " ")}</span>
        <div className="task-row-body">
          <span className="task-row-title">
            {task.parentTaskId ? "↳ " : ""}
            {task.userRequest}
          </span>
          {task.result && <span className="task-row-result">{task.result}</span>}
          {task.error && <span className="task-row-error">{task.error}</span>}
        </div>
        {toolCount > 0 && <span className="task-row-tools">{toolCount}</span>}
        <span className={`task-row-chevron ${open ? "task-row-chevron-open" : ""}`} aria-hidden="true">
          ›
        </span>
      </button>

      {open && (
        <div className="task-detail">
          {toolCount === 0 && <div className="panel-empty">No tool calls — answered directly.</div>}
          {task.toolCalls.map((call) => (
            <ToolCallRow key={call.id} call={call} />
          ))}
        </div>
      )}
    </div>
  );
}

export function TasksPanel({ tasks }: { tasks: Task[] }) {
  const sorted = [...tasks].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const active = sorted.filter((t) => ACTIVE_STATUSES.includes(t.status));
  const recent = sorted.filter((t) => !ACTIVE_STATUSES.includes(t.status)).slice(0, 12);

  return (
    <div className="panel-section">
      <h2 className="panel-heading">
        Active <span className="panel-count">{active.length}</span>
      </h2>
      {active.length === 0 && <div className="panel-empty">Nothing running.</div>}
      {active.map((task) => (
        <TaskRow key={task.id} task={task} />
      ))}

      <h2 className="panel-heading panel-heading-spaced">Recent</h2>
      {recent.length === 0 && <div className="panel-empty">No completed tasks yet.</div>}
      {recent.map((task) => (
        <TaskRow key={task.id} task={task} />
      ))}
    </div>
  );
}
