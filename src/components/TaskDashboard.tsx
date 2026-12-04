"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useTransition,
} from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import {
  createTask,
  deleteTask,
  togglePinTask,
  updateTaskStatus,
} from "@/app/actions/tasks";
import {
  getFocusAnalytics,
  getTaskFocusProgress,
  getTodayFocusTime,
  resumeTaskSprint,
  startTaskSprint,
} from "@/app/actions/focus";
import type { Task, TaskPriority, TaskStatus } from "@/types/task";
import { FocusTimer, type FocusTimerStatus } from "./FocusTimer";
import DatePicker from "react-datepicker";
import {
  BarChart3,
  Check,
  CheckCircle2,
  Circle,
  Clock,
  Loader2,
  Play,
  LogOut,
  Moon,
  Pin,
  Plus,
  Search,
  Sun,
  Timer,
  Trash2,
} from "lucide-react";

const PRIORITY_STYLES: Record<TaskPriority, string> = {
  low: "bg-zinc-100 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300",
  medium: "bg-sky-50 text-sky-700 dark:bg-sky-950/60 dark:text-sky-300",
  high: "bg-amber-50 text-amber-700 dark:bg-amber-950/60 dark:text-amber-300",
  urgent: "bg-rose-50 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300",
};

type FilterTab = "all" | "active" | "completed" | "today";

type FocusStartRequest = {
  taskId: string;
  taskTitle: string;
  durationSeconds: number;
  segmentId: string;
  startedAt: string;
  plannedEndAt: string;
  requestId: number;
};

type TaskCompletionRequest = {
  taskId: string;
  requestId: number;
};

type FocusAnalytics = {
  totalSeconds: number;
  categories: { category: string; seconds: number }[];
};

const ANALYTICS_BAR_COLORS = [
  "bg-indigo-500",
  "bg-emerald-500",
  "bg-amber-500",
  "bg-sky-500",
  "bg-rose-500",
];

function formatLocalDate(date: Date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function parseLocalDate(value: string) {
  const [year, month, day] = value.split("-").map(Number);
  return new Date(year, month - 1, day);
}

function formatDueDate(value: string) {
  return parseLocalDate(value.slice(0, 10)).toLocaleDateString();
}

function getErrorMessage(error: unknown) {
  return error instanceof Error ? error.message : "Something went wrong.";
}

function formatWorkedTime(seconds: number) {
  if (seconds < 60) return `${seconds}s`;
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (hours === 0) return `${minutes}m`;
  return `${hours}h ${minutes}m`;
}

function getTaskProgress(
  status: TaskStatus,
  focusedSeconds: number,
  durationMinutes: number
) {
  if (status === "completed") {
    return { percent: 100, color: "bg-emerald-500" };
  }
  const percent = Math.min(
    100,
    Math.floor((focusedSeconds / (durationMinutes * 60)) * 100)
  );
  return {
    percent,
    color:
      percent === 0
        ? "bg-zinc-400"
        : percent === 100
          ? "bg-emerald-500"
          : "bg-indigo-500",
  };
}

export function TaskDashboard({
  initialTasks,
  userEmail,
}: {
  initialTasks: Task[];
  userEmail: string;
}) {
  const router = useRouter();
  const supabase = createClient();
  const [isPending, startTransition] = useTransition();

  const [tasks, setTasks] = useState<Task[]>(initialTasks);
  const [title, setTitle] = useState("");
  const [priority, setPriority] = useState<TaskPriority>("medium");
  const [category, setCategory] = useState("General");
  const [durationMinutes, setDurationMinutes] = useState("25");
  const [dueDate, setDueDate] = useState("");
  const [taskActionError, setTaskActionError] = useState<string | null>(null);
  const [filter, setFilter] = useState<FilterTab>("all");
  const [search, setSearch] = useState("");
  const [dark, setDark] = useState(false);
  const [timerStartRequest, setTimerStartRequest] =
    useState<FocusStartRequest | null>(null);
  const [isStartingSprint, setIsStartingSprint] = useState(false);
  const [completionRequest, setCompletionRequest] =
    useState<TaskCompletionRequest | null>(null);
  const [timerStatus, setTimerStatus] = useState<FocusTimerStatus>({
    isReady: false,
    mode: "focus",
    isRunning: false,
    secondsLeft: 0,
    taskTitle: null,
    taskId: null,
    taskStatus: null,
    segmentElapsedSeconds: 0,
    segmentElapsedTodaySeconds: 0,
    segmentStartedAt: null,
    isComplete: false,
  });
  const [todayFocusSeconds, setTodayFocusSeconds] = useState(0);
  const [todayFocusError, setTodayFocusError] = useState<string | null>(null);
  const [focusProgressSeconds, setFocusProgressSeconds] = useState<
    Record<string, number>
  >({});
  const [focusProgressError, setFocusProgressError] = useState<string | null>(
    null
  );
  const [showAnalytics, setShowAnalytics] = useState(false);
  const [analytics, setAnalytics] = useState<FocusAnalytics | null>(null);
  const [analyticsLoading, setAnalyticsLoading] = useState(false);
  const [analyticsError, setAnalyticsError] = useState<string | null>(null);

  const inputRef = useRef<HTMLInputElement>(null);
  const startRequestCounter = useRef(0);
  const completionRequestCounter = useRef(0);

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        inputRef.current?.focus();
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  useEffect(() => {
    document.documentElement.classList.toggle("dark", dark);
  }, [dark]);

  useEffect(() => {
    setDueDate(formatLocalDate(new Date()));
  }, []);

  const refreshTaskFocusProgress = useCallback(
    async (taskId?: string | null, elapsedSeconds = 0) => {
      if (taskId && elapsedSeconds > 0) {
        setFocusProgressSeconds((previous) => ({
          ...previous,
          [taskId]: (previous[taskId] ?? 0) + elapsedSeconds,
        }));
      }

      try {
        setFocusProgressSeconds(await getTaskFocusProgress());
        setFocusProgressError(null);
      } catch (error) {
        setFocusProgressError(getErrorMessage(error));
      }
    },
    []
  );

  const refreshTodayFocusTime = useCallback(async () => {
    const now = new Date();
    const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const end = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
    try {
      setTodayFocusSeconds(
        await getTodayFocusTime(start.toISOString(), end.toISOString())
      );
      setTodayFocusError(null);
    } catch (error) {
      setTodayFocusError(getErrorMessage(error));
    }
  }, []);

  const finishStartRequest = useCallback((taskId: string) => {
    setIsStartingSprint(false);
    setTimerStartRequest((request) =>
      request?.taskId === taskId ? null : request
    );
  }, []);

  const handleTimerStatusChange = useCallback((status: FocusTimerStatus) => {
    setTimerStatus(status);
    const nextStatus = status.taskStatus;
    if (
      !status.taskId ||
      (nextStatus !== "active" && nextStatus !== "in_progress")
    ) {
      return;
    }

    setTasks((currentTasks) =>
      currentTasks.map((task) =>
        task.id === status.taskId && task.status !== nextStatus
          ? {
              ...task,
              status: nextStatus,
              completed_at: null,
            }
          : task
      )
    );
  }, []);

  const handleSegmentEnded = useCallback(
    (
      taskId: string | null,
      elapsedSeconds: number,
      taskStatus: TaskStatus
    ) => {
      void refreshTaskFocusProgress(taskId, elapsedSeconds);
      void refreshTodayFocusTime();
      if (taskId && taskStatus === "active") {
        setTasks((currentTasks) =>
          currentTasks.map((task) =>
            task.id === taskId
              ? { ...task, status: "active", completed_at: null }
              : task
          )
        );
      }
    },
    [refreshTaskFocusProgress, refreshTodayFocusTime]
  );

  const handleTaskDurationChange = useCallback(
    (taskId: string, durationMinutes: number) => {
      setTasks((currentTasks) =>
        currentTasks.map((task) =>
          task.id === taskId
            ? { ...task, duration_minutes: durationMinutes }
            : task
        )
      );
      void refreshTaskFocusProgress();
    },
    [refreshTaskFocusProgress]
  );

  useEffect(() => {
    void refreshTaskFocusProgress();
  }, [refreshTaskFocusProgress]);

  useEffect(() => {
    void refreshTodayFocusTime();
    const intervalId = window.setInterval(() => {
      void refreshTodayFocusTime();
    }, 60_000);
    return () => window.clearInterval(intervalId);
  }, [refreshTodayFocusTime]);

  const stats = useMemo(() => {
    const total = tasks.length;
    const completed = tasks.filter((t) => t.status === "completed").length;
    const active = total - completed;
    const rate = total === 0 ? 0 : Math.round((completed / total) * 100);
    return { total, completed, active, rate };
  }, [tasks]);

  const filteredTasks = useMemo(() => {
    const todayStr = formatLocalDate(new Date());
    return tasks
      .filter((task) => {
        if (filter === "active" && task.status === "completed") return false;
        if (filter === "completed" && task.status !== "completed") return false;
        if (filter === "today") {
          if (!task.due_date || !task.due_date.startsWith(todayStr)) return false;
        }
        if (search.trim()) {
          const q = search.toLowerCase();
          return (
            task.title.toLowerCase().includes(q) ||
            task.category.toLowerCase().includes(q)
          );
        }
        return true;
      })
      .sort((a, b) => Number(b.is_pinned) - Number(a.is_pinned));
  }, [tasks, filter, search]);

  async function handleAddTask(e: React.FormEvent) {
    e.preventDefault();
    if (!title.trim()) return;

    const parsedDuration = Number(durationMinutes);
    if (
      !Number.isSafeInteger(parsedDuration) ||
      parsedDuration < 1 ||
      parsedDuration > 2_147_483_647
    ) {
      setTaskActionError("Duration must be a positive whole number of minutes.");
      return;
    }

    const tempId = `temp-${Date.now()}`;
    const optimistic: Task = {
      id: tempId,
      user_id: "me",
      title: title.trim(),
      description: null,
      status: "todo",
      priority,
      category: category.trim() || "General",
      duration_minutes: parsedDuration,
      due_date: dueDate || null,
      is_pinned: false,
      completed_at: null,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };

    setTasks((prev) => [optimistic, ...prev]);
    setTitle("");
    setTaskActionError(null);

    startTransition(async () => {
      try {
        const created = await createTask({
          title: optimistic.title,
          priority: optimistic.priority,
          category: optimistic.category,
          duration_minutes: optimistic.duration_minutes,
          due_date: optimistic.due_date,
        });
        setTasks((prev) => prev.map((t) => (t.id === tempId ? created : t)));
      } catch (error) {
        setTasks((prev) => prev.filter((task) => task.id !== tempId));
        setTitle(optimistic.title);
        setTaskActionError(getErrorMessage(error));
      }
    });
  }

  function handleResumeWork(task: Task) {
    if (task.status !== "active" && task.status !== "in_progress") return;
    if (!timerStatus.isReady || isStartingSprint) return;
    if (timerStatus.taskId !== null || timerStatus.isRunning) {
      setTaskActionError("Pause the running sprint before switching tasks.");
      return;
    }

    setTaskActionError(null);
    setIsStartingSprint(true);

    startTransition(async () => {
      try {
        const segment = await resumeTaskSprint(task.id);
        setTasks((previous) =>
          previous.map((current) =>
            current.id === task.id
              ? { ...current, status: "in_progress", completed_at: null }
              : current
          )
        );
        startRequestCounter.current += 1;
        setTimerStartRequest({
          taskId: task.id,
          taskTitle: task.title,
          durationSeconds: segment.duration_seconds,
          segmentId: segment.id,
          startedAt: segment.started_at,
          plannedEndAt: segment.planned_end_at,
          requestId: startRequestCounter.current,
        });
      } catch (error) {
        setIsStartingSprint(false);
        setTaskActionError(getErrorMessage(error));
      }
    });
  }

  function handleStartWork(task: Task) {
    if (task.status !== "todo") return;
    if (!timerStatus.isReady) return;
    if (isStartingSprint) return;
    if (timerStatus.taskId !== null || timerStatus.isRunning) {
      setTaskActionError("Pause the running sprint before starting another task.");
      return;
    }

    setTaskActionError(null);
    setIsStartingSprint(true);

    startTransition(async () => {
      try {
        const segment = await startTaskSprint(task.id);

        setTasks((prev) =>
          prev.map((current) =>
            current.id === task.id
              ? { ...current, status: "in_progress", completed_at: null }
              : current
          )
        );
        startRequestCounter.current += 1;
        setTimerStartRequest({
          taskId: task.id,
          taskTitle: task.title,
          durationSeconds: task.duration_minutes * 60,
          segmentId: segment.id,
          startedAt: segment.started_at,
          plannedEndAt: segment.planned_end_at,
          requestId: startRequestCounter.current,
        });
      } catch (error) {
        setIsStartingSprint(false);
        setTaskActionError(getErrorMessage(error));
      }
    });
  }

  function handleToggleComplete(task: Task) {
    const nextStatus: TaskStatus =
      task.status === "completed" ? "todo" : "completed";

    startTransition(async () => {
      try {
        const updatedTask = await updateTaskStatus(task.id, nextStatus);
        setTasks((prev) =>
          prev.map((current) =>
            current.id === task.id ? { ...current, ...updatedTask } : current
          )
        );

        if (nextStatus === "completed") {
          completionRequestCounter.current += 1;
          setCompletionRequest({
            taskId: task.id,
            requestId: completionRequestCounter.current,
          });
        }
      } catch (error) {
        setTaskActionError(getErrorMessage(error));
      }
    });
  }

  function handlePin(task: Task) {
    setTaskActionError(null);
    startTransition(async () => {
      try {
        await togglePinTask(task.id, task.is_pinned);
        setTasks((prev) =>
          prev.map((current) =>
            current.id === task.id
              ? { ...current, is_pinned: !task.is_pinned }
              : current
          )
        );
      } catch (error) {
        setTaskActionError(getErrorMessage(error));
      }
    });
  }

  function handleDelete(id: string) {
    if (timerStatus.taskId === id) {
      setTaskActionError("Complete the active task before deleting it.");
      return;
    }

    setTaskActionError(null);
    startTransition(async () => {
      try {
        await deleteTask(id);
        setTasks((prev) => prev.filter((task) => task.id !== id));
      } catch (error) {
        setTaskActionError(getErrorMessage(error));
      }
    });
  }

  async function handleSignOut() {
    try {
      const { error } = await supabase.auth.signOut();
      if (error) throw error;
      router.push("/login");
      router.refresh();
    } catch (error) {
      setTaskActionError(getErrorMessage(error));
    }
  }

  async function refreshAnalytics() {
    setAnalyticsLoading(true);
    setAnalyticsError(null);
    try {
      setAnalytics(await getFocusAnalytics());
    } catch (error) {
      setAnalyticsError(getErrorMessage(error));
    } finally {
      setAnalyticsLoading(false);
    }
  }

  function toggleAnalytics() {
    const opening = !showAnalytics;
    setShowAnalytics(opening);
    if (opening) void refreshAnalytics();
  }

  const largestCategorySeconds = Math.max(
    1,
    ...(analytics?.categories.map((category) => category.seconds) ?? [])
  );
  const timerMinutes = String(Math.floor(timerStatus.secondsLeft / 60)).padStart(
    2,
    "0"
  );
  const timerSeconds = String(timerStatus.secondsLeft % 60).padStart(2, "0");
  const todayTotalFocusSeconds =
    todayFocusSeconds + timerStatus.segmentElapsedTodaySeconds;

  return (
    <div className="mx-auto max-w-5xl px-4 py-8 sm:px-6">
      <header className="mb-8 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-indigo-600 text-white shadow-sm">
            <CheckCircle2 className="h-5 w-5" />
          </div>
          <div>
            <h1 className="text-xl font-semibold tracking-tight">FocusFlow</h1>
            <p className="text-xs text-zinc-500 dark:text-zinc-400">
              Signed in as {userEmail}
            </p>
          </div>
          {todayFocusError && (
            <p role="alert" className="mt-2 text-xs text-rose-600 dark:text-rose-400">
              Could not load today&apos;s focus time: {todayFocusError}
            </p>
          )}
        </div>

        <div className="flex items-center gap-2">
          <div
            aria-label={`Total task focus time today: ${formatWorkedTime(todayTotalFocusSeconds)}`}
            className="flex items-center gap-2 rounded-xl border border-zinc-200 bg-white px-3 py-2 text-xs text-zinc-700 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300"
          >
            <Clock className="h-4 w-4 text-indigo-500" />
            <span className="hidden sm:inline">Today</span>
            <strong className="font-mono">
              {formatWorkedTime(todayTotalFocusSeconds)}
            </strong>
          </div>
          {timerStatus.isRunning && (
            <div
              aria-live="polite"
              className="flex max-w-56 items-center gap-2 rounded-xl border border-indigo-200 bg-indigo-50 px-3 py-2 text-xs text-indigo-700 dark:border-indigo-900 dark:bg-indigo-950/60 dark:text-indigo-300"
            >
              <Timer className="h-4 w-4 shrink-0" />
              <span className="hidden truncate sm:inline">
                Focus · {timerStatus.taskTitle}
              </span>
              <span className="font-mono font-semibold">
                {timerMinutes}:{timerSeconds}
              </span>
            </div>
          )}
          <button
            type="button"
            onClick={toggleAnalytics}
            className={`flex h-9 items-center gap-1.5 rounded-xl border px-3 text-xs font-medium transition ${
              showAnalytics
                ? "border-indigo-300 bg-indigo-50 text-indigo-700 dark:border-indigo-800 dark:bg-indigo-950/60 dark:text-indigo-300"
                : "border-zinc-200 bg-white text-zinc-600 hover:bg-zinc-100 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
            }`}
            aria-expanded={showAnalytics}
          >
            <BarChart3 className="h-4 w-4" />
            Analytics
          </button>
          <button
            type="button"
            onClick={() => setDark((d) => !d)}
            className="flex h-9 w-9 items-center justify-center rounded-xl border border-zinc-200 bg-white text-zinc-600 transition hover:bg-zinc-100 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
            aria-label="Toggle theme"
          >
            {dark ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
          </button>
          <button
            type="button"
            onClick={handleSignOut}
            className="flex items-center gap-1.5 rounded-xl border border-zinc-200 bg-white px-3 py-2 text-xs font-medium text-zinc-700 transition hover:bg-zinc-100 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
          >
            <LogOut className="h-3.5 w-3.5" />
            Sign Out
          </button>
        </div>
      </header>

      {showAnalytics && (
        <section
          aria-label="Focus time analytics for the last 30 days"
          className="mb-6 rounded-2xl border border-zinc-200/80 bg-white p-5 shadow-sm dark:border-zinc-800 dark:bg-zinc-900"
        >
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold">Focus time by category</h2>
              <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
                Actual focus timer time · Last 30 days · Pauses excluded
              </p>
            </div>
            <div className="flex items-center gap-3">
              <p className="text-sm font-semibold">
                Total: {formatWorkedTime(analytics?.totalSeconds ?? 0)}
              </p>
              <button
                type="button"
                onClick={() => void refreshAnalytics()}
                disabled={analyticsLoading}
                className="rounded-lg border border-zinc-200 px-2.5 py-1.5 text-xs text-zinc-600 transition hover:bg-zinc-100 disabled:opacity-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
              >
                Refresh
              </button>
            </div>
          </div>

          {analyticsLoading ? (
            <p className="flex items-center gap-2 py-4 text-sm text-zinc-500">
              <Loader2 className="h-4 w-4 animate-spin" />
              Loading analytics...
            </p>
          ) : analyticsError ? (
            <p role="alert" className="py-3 text-sm text-rose-600 dark:text-rose-400">
              {analyticsError}
            </p>
          ) : analytics?.categories.length ? (
            <div className="space-y-3">
              {analytics.categories.map((item, index) => (
                <div
                  key={item.category}
                  className="grid grid-cols-[minmax(5rem,8rem)_1fr_auto] items-center gap-3 text-xs"
                >
                  <span className="truncate font-medium">{item.category}</span>
                  <div
                    className="h-2 overflow-hidden rounded-full bg-zinc-100 dark:bg-zinc-800"
                    role="progressbar"
                    aria-label={`${item.category} focus time`}
                    aria-valuemin={0}
                    aria-valuemax={largestCategorySeconds}
                    aria-valuenow={item.seconds}
                  >
                    <div
                      className={`h-full rounded-full ${
                        ANALYTICS_BAR_COLORS[index % ANALYTICS_BAR_COLORS.length]
                      }`}
                      style={{
                        width: `${(item.seconds / largestCategorySeconds) * 100}%`,
                      }}
                    />
                  </div>
                  <span className="whitespace-nowrap text-zinc-500 dark:text-zinc-400">
                    {formatWorkedTime(item.seconds)}
                  </span>
                </div>
              ))}
            </div>
          ) : (
            <p className="py-3 text-sm text-zinc-500 dark:text-zinc-400">
              No focus time recorded in the last 30 days yet.
            </p>
          )}
        </section>
      )}

      <div className="grid gap-6 lg:grid-cols-[1fr_280px]">
        <section className="space-y-5">
          <form
            onSubmit={handleAddTask}
            className="rounded-2xl border border-zinc-200/80 bg-white p-4 shadow-sm dark:border-zinc-800 dark:bg-zinc-900"
          >
            <div className="flex gap-2">
              <input
                ref={inputRef}
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Add a task... (Press Cmd/Ctrl + K)"
                className="flex-1 rounded-xl border border-zinc-200 bg-zinc-50 px-3.5 py-2.5 text-sm outline-none transition focus:border-indigo-500 focus:bg-white focus:ring-2 focus:ring-indigo-500/20 dark:border-zinc-800 dark:bg-zinc-950 dark:focus:border-indigo-400"
              />
              <button
                type="submit"
                disabled={!title.trim() || isPending}
                className="flex items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-medium text-white shadow-sm transition hover:bg-indigo-500 disabled:opacity-50"
              >
                <Plus className="h-4 w-4" />
                Add
              </button>
            </div>

            <div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
              <select
                value={priority}
                onChange={(e) => setPriority(e.target.value as TaskPriority)}
                className="rounded-lg border border-zinc-200 bg-zinc-50 px-2.5 py-1.5 outline-none dark:border-zinc-800 dark:bg-zinc-950"
              >
                <option value="low">Low Priority</option>
                <option value="medium">Medium Priority</option>
                <option value="high">High Priority</option>
                <option value="urgent">Urgent</option>
              </select>

              <input
                type="text"
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                placeholder="Category (e.g. DSA, Work)"
                className="w-36 rounded-lg border border-zinc-200 bg-zinc-50 px-2.5 py-1.5 outline-none dark:border-zinc-800 dark:bg-zinc-950"
              />

              <label className="flex items-center gap-1.5">
                <input
                  type="number"
                  min="1"
                  max="2147483647"
                  step="1"
                  required
                  value={durationMinutes}
                  onChange={(e) => setDurationMinutes(e.target.value)}
                  aria-label="Task duration in minutes"
                  className="w-20 rounded-lg border border-zinc-200 bg-zinc-50 px-2.5 py-1.5 outline-none dark:border-zinc-800 dark:bg-zinc-950"
                />
                <span className="text-zinc-500 dark:text-zinc-400">min</span>
              </label>

              <DatePicker
                selected={dueDate ? parseLocalDate(dueDate) : null}
                onChange={(date: Date | null) =>
                  setDueDate(date ? formatLocalDate(date) : "")
                }
                dateFormat="MMM d, yyyy"
                calendarClassName="focusflow-calendar"
                className="w-36 rounded-lg border border-zinc-200 bg-zinc-50 px-2.5 py-1.5 outline-none dark:border-zinc-800 dark:bg-zinc-950"
                placeholderText="Due date"
                aria-label="Task due date"
                isClearable
              />
            </div>
          </form>

          {taskActionError && (
            <p
              role="alert"
              className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-sm text-rose-700 dark:border-rose-900/50 dark:bg-rose-950/40 dark:text-rose-300"
            >
              {taskActionError}
            </p>
          )}
          {focusProgressError && (
            <p
              role="alert"
              className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-sm text-rose-700 dark:border-rose-900/50 dark:bg-rose-950/40 dark:text-rose-300"
            >
              Could not load task focus progress: {focusProgressError}
            </p>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex gap-1 rounded-xl bg-zinc-200/60 p-1 text-xs font-medium dark:bg-zinc-900">
              {(["all", "active", "today", "completed"] as FilterTab[]).map(
                (tab) => (
                  <button
                    key={tab}
                    type="button"
                    onClick={() => setFilter(tab)}
                    className={`rounded-lg px-3 py-1.5 capitalize transition ${
                      filter === tab
                        ? "bg-white text-zinc-900 shadow-sm dark:bg-zinc-800 dark:text-white"
                        : "text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-200"
                    }`}
                  >
                    {tab}
                  </button>
                )
              )}
            </div>

            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-400" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search tasks..."
                className="rounded-xl border border-zinc-200 bg-white py-1.5 pl-8 pr-3 text-xs outline-none focus:border-indigo-500 dark:border-zinc-800 dark:bg-zinc-900"
              />
            </div>
          </div>

          <div className="space-y-2">
            {filteredTasks.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-zinc-300 py-12 text-center text-sm text-zinc-500 dark:border-zinc-800 dark:text-zinc-400">
                No tasks match this view. Add one above to get started.
              </div>
            ) : (
              filteredTasks.map((task) => {
                const done = task.status === "completed";
                const totalFocusSeconds =
                  (focusProgressSeconds[task.id] ?? 0) +
                  (timerStatus.taskId === task.id
                    ? timerStatus.segmentElapsedSeconds
                    : 0);
                const progress = getTaskProgress(
                  task.status,
                  totalFocusSeconds,
                  task.duration_minutes
                );
                return (
                  <div
                    key={task.id}
                    className={`group flex items-center justify-between gap-3 rounded-2xl border bg-white p-3.5 transition hover:border-indigo-300 dark:bg-zinc-900 dark:hover:border-indigo-800 ${
                      task.is_pinned
                        ? "border-indigo-300/80 dark:border-indigo-800/80"
                        : "border-zinc-200/80 dark:border-zinc-800"
                    }`}
                  >
                    <div className="flex min-w-0 items-center gap-3">
                      <button
                        type="button"
                        disabled={isPending}
                        onClick={(e) => {
                          handleToggleComplete(task);
                        }}
                        className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full border transition disabled:opacity-50 ${
                          done
                            ? "border-emerald-500 bg-emerald-500 text-white"
                            : "border-zinc-300 text-transparent hover:border-indigo-500 dark:border-zinc-700"
                        }`}
                        aria-label={done ? "Mark incomplete" : "Mark complete"}
                      >
                        {done ? (
                          <Check className="h-3 w-3" />
                        ) : (
                          <Circle className="h-3 w-3" />
                        )}
                      </button>

                      <div className="min-w-0">
                        <p
                          className={`truncate text-sm font-medium ${
                            done
                              ? "text-zinc-400 line-through dark:text-zinc-500"
                              : "text-zinc-900 dark:text-zinc-100"
                          }`}
                        >
                          {task.title}
                        </p>
                        <div className="mt-1 flex items-center gap-2">
                          <div
                            className="h-1.5 w-28 overflow-hidden rounded-full bg-zinc-100 dark:bg-zinc-800"
                            role="progressbar"
                            aria-label={`${task.title} progress`}
                            aria-valuemin={0}
                            aria-valuemax={100}
                            aria-valuenow={progress.percent}
                            aria-valuetext={`${progress.percent}% of planned focus time`}
                          >
                            <div
                              className={`h-full rounded-full transition-all ${progress.color}`}
                              style={{ width: `${progress.percent}%` }}
                            />
                          </div>
                          <span className="text-[10px] text-zinc-500 dark:text-zinc-400">
                            {formatWorkedTime(totalFocusSeconds)} /{" "}
                            {task.duration_minutes}m · {progress.percent}%
                          </span>
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px]">
                          <span
                            className={`rounded-md px-2 py-0.5 font-medium capitalize ${
                              PRIORITY_STYLES[task.priority]
                            }`}
                          >
                            {task.priority}
                          </span>
                          <span className="rounded-md bg-zinc-100 px-2 py-0.5 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-400">
                            {task.category}
                          </span>
                          <span className="flex items-center gap-1 text-zinc-500 dark:text-zinc-400">
                            <Timer className="h-3 w-3" />
                            {task.duration_minutes} min
                          </span>
                          {task.status === "in_progress" && (
                            <span className="rounded-md bg-indigo-50 px-2 py-0.5 font-medium text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300">
                              In progress
                            </span>
                          )}
                          {task.status === "active" && (
                            <span className="rounded-md bg-amber-50 px-2 py-0.5 font-medium text-amber-700 dark:bg-amber-950/60 dark:text-amber-300">
                              Active
                            </span>
                          )}
                          {task.due_date && (
                            <span className="flex items-center gap-1 text-zinc-500 dark:text-zinc-400">
                              <Clock className="h-3 w-3" />
                              {formatDueDate(task.due_date)}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-1 opacity-100 sm:opacity-0 sm:group-hover:opacity-100">
                      {(task.status === "todo" ||
                        task.status === "active" ||
                        task.status === "in_progress") && (
                        <button
                          type="button"
                          disabled={
                            !timerStatus.isReady ||
                            isPending ||
                            isStartingSprint ||
                            timerStatus.taskId !== null ||
                            timerStatus.isRunning
                          }
                          onClick={() =>
                            task.status === "todo"
                              ? handleStartWork(task)
                              : handleResumeWork(task)
                          }
                          className="flex items-center gap-1 rounded-lg px-2 py-1.5 text-xs font-medium text-indigo-600 transition hover:bg-indigo-50 disabled:opacity-50 dark:text-indigo-400 dark:hover:bg-indigo-950/40"
                          aria-label={`${
                            task.status === "todo" ? "Start" : "Resume"
                          } sprint for ${task.title}`}
                          title={
                            timerStatus.taskId !== null
                              ? "Pause the running sprint before switching tasks"
                              : timerStatus.isRunning
                                ? "Pause the running sprint before switching tasks"
                              : undefined
                          }
                        >
                          {task.status === "todo" ? (
                            <>
                              <Play className="h-3.5 w-3.5" />
                              Start sprint
                            </>
                          ) : (
                            <>
                              <Play className="h-3.5 w-3.5" />
                              Resume sprint
                            </>
                          )}
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={isPending}
                        onClick={(e) => {
                          e.stopPropagation();
                          handlePin(task);
                        }}
                        className={`rounded-lg p-1.5 transition hover:bg-zinc-100 disabled:opacity-50 dark:hover:bg-zinc-800 ${
                          task.is_pinned
                            ? "text-indigo-600 dark:text-indigo-400"
                            : "text-zinc-400"
                        }`}
                        aria-label="Pin task"
                      >
                        <Pin className="h-4 w-4" />
                      </button>
                      <button
                        type="button"
                        disabled={isPending || timerStatus.taskId === task.id}
                        onClick={(e) => {
                          e.stopPropagation();
                          handleDelete(task.id);
                        }}
                        className="rounded-lg p-1.5 text-zinc-400 transition hover:bg-rose-50 hover:text-rose-600 disabled:cursor-not-allowed disabled:opacity-30 dark:hover:bg-rose-950/50 dark:hover:text-rose-400"
                        aria-label="Delete task"
                        title={
                          timerStatus.taskId === task.id
                            ? "Complete this task before deleting it"
                            : undefined
                        }
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </section>

        <aside className="space-y-4">
          <div className="rounded-2xl border border-zinc-200/80 bg-white p-4 shadow-sm dark:border-zinc-800 dark:bg-zinc-900">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
              Progress
            </h2>
            <div className="mt-3 flex items-baseline justify-between">
              <span className="text-3xl font-bold">{stats.rate}%</span>
              <span className="text-xs text-zinc-500 dark:text-zinc-400">
                {stats.completed}/{stats.total} completed
              </span>
            </div>
            <div className="mt-3 h-2 w-full overflow-hidden rounded-full bg-zinc-100 dark:bg-zinc-800">
              <div
                className="h-full rounded-full bg-indigo-600 transition-all duration-300"
                style={{ width: `${stats.rate}%` }}
              />
            </div>
          </div>

          <FocusTimer
            startRequest={timerStartRequest}
            completionRequest={completionRequest}
            onStatusChange={handleTimerStatusChange}
            onSegmentEnded={handleSegmentEnded}
            onTaskDurationChange={handleTaskDurationChange}
            onStartRequestFinished={finishStartRequest}
          />
        </aside>
      </div>
    </div>
  );
}
