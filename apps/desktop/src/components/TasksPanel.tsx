import type { Task, TaskStatus } from "@jarvis/core";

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

function TaskRow({ task }: { task: Task }) {
  return (
    <div className="task-row">
      <span className={`status-pill ${STATUS_CLASS[task.status]}`}>{task.status.replace(/_/g, " ")}</span>
      <div className="task-row-body">
        <span className="task-row-title">
          {task.parentTaskId ? "↳ " : ""}
          {task.userRequest}
        </span>
        {task.result && <span className="task-row-result">{task.result}</span>}
        {task.error && <span className="task-row-error">{task.error}</span>}
      </div>
    </div>
  );
}

export function TasksPanel({ tasks }: { tasks: Task[] }) {
  const sorted = [...tasks].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const active = sorted.filter((t) => ACTIVE_STATUSES.includes(t.status));
  const recent = sorted.filter((t) => !ACTIVE_STATUSES.includes(t.status)).slice(0, 8);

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
