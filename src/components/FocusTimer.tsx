"use client";

import { useEffect, useRef, useState } from "react";
import {
  endFocusSegment,
  getActiveFocusSegment,
  pauseFocusSegment,
} from "@/app/actions/focus";
import type { TaskStatus } from "@/types/task";
import { Pause, Timer } from "lucide-react";

type TimerMode = "focus";

type TimerSession = {
  mode: TimerMode;
  taskId: string | null;
  taskTitle: string | null;
  taskStatus: TaskStatus | null;
  segmentId: string | null;
  segmentStartedAt: number | null;
  isRunning: boolean;
  remainingSeconds: number;
  durationSeconds: number;
  endsAt: number | null;
};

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

export type FocusTimerStatus = {
  isReady: boolean;
  mode: TimerMode;
  isRunning: boolean;
  secondsLeft: number;
  taskTitle: string | null;
  taskId: string | null;
  taskStatus: TaskStatus | null;
  segmentElapsedSeconds: number;
  segmentElapsedTodaySeconds: number;
  segmentStartedAt: number | null;
  isComplete: boolean;
};

const FOCUS_DURATION = 25 * 60;
const STORAGE_KEY = "focusflow.focus-sprint.v1";

function createInitialSession(): TimerSession {
  return {
    mode: "focus",
    taskId: null,
    taskTitle: null,
    taskStatus: null,
    segmentId: null,
    segmentStartedAt: null,
    isRunning: false,
    remainingSeconds: 0,
    durationSeconds: FOCUS_DURATION,
    endsAt: null,
  };
}

function isTimerSession(value: unknown): value is TimerSession {
  if (!value || typeof value !== "object") return false;

  const session = value as Record<string, unknown>;
  return (
    session.mode === "focus" &&
    (session.taskId === null || typeof session.taskId === "string") &&
    (session.taskTitle === null || typeof session.taskTitle === "string") &&
    (session.taskStatus === undefined ||
      session.taskStatus === null ||
      session.taskStatus === "todo" ||
      session.taskStatus === "active" ||
      session.taskStatus === "in_progress" ||
      session.taskStatus === "completed") &&
    (session.segmentId === undefined ||
      session.segmentId === null ||
      typeof session.segmentId === "string") &&
    (session.segmentStartedAt === undefined ||
      session.segmentStartedAt === null ||
      (typeof session.segmentStartedAt === "number" &&
        Number.isFinite(session.segmentStartedAt))) &&
    typeof session.isRunning === "boolean" &&
    typeof session.remainingSeconds === "number" &&
    Number.isSafeInteger(session.remainingSeconds) &&
    session.remainingSeconds >= 0 &&
    typeof session.durationSeconds === "number" &&
    Number.isSafeInteger(session.durationSeconds) &&
    session.durationSeconds > 0 &&
    session.remainingSeconds <= session.durationSeconds &&
    (session.endsAt === null ||
      (typeof session.endsAt === "number" && Number.isFinite(session.endsAt))) &&
    (!session.isRunning || typeof session.endsAt === "number")
  );
}

function getRemainingSeconds(session: TimerSession) {
  if (session.isRunning && session.endsAt !== null) {
    return Math.max(0, Math.ceil((session.endsAt - Date.now()) / 1000));
  }
  return session.remainingSeconds;
}

function getSegmentElapsedSeconds(session: TimerSession) {
  if (session.segmentId === null || session.segmentStartedAt === null) return 0;
  const end = session.endsAt ?? Date.now();
  return Math.max(
    0,
    Math.floor((Math.min(Date.now(), end) - session.segmentStartedAt) / 1000)
  );
}

function getSegmentElapsedTodaySeconds(session: TimerSession) {
  if (!session.isRunning || session.segmentStartedAt === null) return 0;
  const now = Date.now();
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const start = Math.max(session.segmentStartedAt, today.getTime());
  const end = Math.min(now, session.endsAt ?? now);
  return Math.max(0, Math.floor((end - start) / 1000));
}

function getErrorMessage(error: unknown) {
  return error instanceof Error ? error.message : "Could not update focus time.";
}

export function FocusTimer({
  startRequest,
  completionRequest,
  onStatusChange,
  onSegmentEnded,
  onStartRequestFinished,
}: {
  startRequest?: FocusStartRequest | null;
  completionRequest?: TaskCompletionRequest | null;
  onStatusChange?: (status: FocusTimerStatus) => void;
  onSegmentEnded?: (
    taskId: string | null,
    elapsedSeconds: number,
    taskStatus: TaskStatus
  ) => void;
  onStartRequestFinished?: (taskId: string) => void;
}) {
  const [session, setSession] = useState<TimerSession>(createInitialSession);
  const [secondsLeft, setSecondsLeft] = useState(0);
  const [isReady, setIsReady] = useState(false);
  const [actionPending, setActionPending] = useState(false);
  const [timerError, setTimerError] = useState<string | null>(null);
  const handledStartRequest = useRef<number | null>(null);
  const handledCompletionRequest = useRef<number | null>(null);
  const endingSegment = useRef<string | null>(null);

  useEffect(() => {
    let cancelled = false;

    async function restoreTimer() {
      let restored = createInitialSession();

      try {
        const stored = window.localStorage.getItem(STORAGE_KEY);
        if (stored) {
          const parsed: unknown = JSON.parse(stored);
          if (isTimerSession(parsed)) {
            restored = {
              ...parsed,
              segmentId: parsed.segmentId ?? null,
              taskStatus:
                parsed.taskStatus ??
                (parsed.taskId
                  ? parsed.isRunning
                    ? "in_progress"
                    : "active"
                  : null),
              segmentStartedAt:
                parsed.segmentStartedAt ??
                (parsed.isRunning && parsed.endsAt !== null
                  ? parsed.endsAt - parsed.remainingSeconds * 1000
                  : null),
            };
          } else {
            console.error("Stored focus timer state is invalid.");
          }
        }
      } catch (error) {
        console.error("Could not restore the focus timer state.", error);
      }

      if (!restored.taskId || !restored.isRunning) {
        restored = createInitialSession();
      }

      let activeLookupSucceeded = false;
      let activeSegmentFound = false;
      try {
        const activeSegment = await getActiveFocusSegment();
        activeLookupSucceeded = true;
        if (activeSegment) {
          activeSegmentFound = true;
          const segmentStartedAt = Date.parse(activeSegment.startedAt);
          const endsAt = Date.parse(activeSegment.plannedEndAt);
          if (!Number.isFinite(segmentStartedAt) || !Number.isFinite(endsAt)) {
            throw new Error("The saved focus session contains invalid timestamps.");
          }
          restored = {
            mode: "focus",
            taskId: activeSegment.taskId,
            taskTitle: activeSegment.taskTitle,
            taskStatus: activeSegment.taskStatus,
            segmentId: activeSegment.id,
            segmentStartedAt,
            isRunning: true,
            remainingSeconds: Math.min(
              activeSegment.durationSeconds,
              Math.max(0, Math.ceil((endsAt - Date.now()) / 1000))
            ),
            durationSeconds: activeSegment.durationSeconds,
            endsAt,
          };
        }
      } catch (error) {
        setTimerError(getErrorMessage(error));
      }

      if (activeLookupSucceeded && !activeSegmentFound) {
        restored = createInitialSession();
      }

      if (cancelled) return;

      let expiredSegmentId: string | null = null;
      let expiredTaskId: string | null = null;
      let expiredSegmentSeconds = 0;
      if (restored.isRunning && getRemainingSeconds(restored) === 0) {
        expiredSegmentId = restored.segmentId;
        expiredTaskId = restored.taskId;
        expiredSegmentSeconds = getSegmentElapsedSeconds(restored);
        restored = {
          ...restored,
          isRunning: false,
          remainingSeconds: 0,
        };
      }

      setSession(restored);
      setSecondsLeft(getRemainingSeconds(restored));
      setIsReady(true);

      if (expiredSegmentId) {
        pauseFocusSegment(expiredSegmentId)
          .then(() => {
            onSegmentEnded?.(expiredTaskId, expiredSegmentSeconds, "active");
            setSession((current) =>
              current.segmentId === expiredSegmentId
                ? createInitialSession()
                : current
            );
          })
          .catch((error: unknown) => {
            setTimerError(getErrorMessage(error));
          });
      }
    }

    void restoreTimer();
    return () => {
      cancelled = true;
    };
  }, [onSegmentEnded]);

  useEffect(() => {
    if (!isReady) return;

    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(session));
    } catch (error) {
      console.error("Could not save the focus timer state.", error);
    }
  }, [isReady, session]);

  useEffect(() => {
    onStatusChange?.({
      isReady,
      mode: session.mode,
      isRunning: session.isRunning,
      secondsLeft,
      taskTitle: session.taskTitle,
      taskId: session.taskId,
      taskStatus: session.taskStatus,
      segmentElapsedSeconds: getSegmentElapsedSeconds(session),
      segmentElapsedTodaySeconds: getSegmentElapsedTodaySeconds(session),
      segmentStartedAt: session.segmentStartedAt,
      isComplete:
        session.taskId !== null &&
        !session.isRunning &&
        session.remainingSeconds === 0,
    });
  }, [
    isReady,
    onStatusChange,
    secondsLeft,
    session.endsAt,
    session.isRunning,
    session.mode,
    session.remainingSeconds,
    session.segmentStartedAt,
    session.taskId,
    session.taskTitle,
    session.taskStatus,
    session.segmentId,
  ]);

  useEffect(() => {
    if (!isReady) return;

    if (!session.isRunning || session.endsAt === null) {
      setSecondsLeft(session.remainingSeconds);
      return;
    }

    function updateCountdown() {
      const remaining = getRemainingSeconds(session);
      setSecondsLeft(remaining);

      if (remaining !== 0) return;

      if (session.segmentId) {
        if (endingSegment.current === session.segmentId) return;
        endingSegment.current = session.segmentId;
        pauseFocusSegment(session.segmentId)
          .then(() => {
            onSegmentEnded?.(
              session.taskId,
              getSegmentElapsedSeconds(session),
              "active"
            );
            setSession((current) =>
              current.segmentId === session.segmentId
                ? createInitialSession()
                : current
            );
          })
          .catch((error: unknown) => {
            setTimerError(getErrorMessage(error));
            setSession((current) =>
              current.segmentId === session.segmentId
                ? {
                    ...current,
                    isRunning: false,
                    remainingSeconds: 0,
                  }
                : current
            );
          });
        return;
      }

      setSession((current) =>
        current.endsAt === session.endsAt
          ? {
              ...current,
              isRunning: false,
              remainingSeconds: 0,
              endsAt: null,
            }
          : current
      );
    }

    updateCountdown();
    const interval = window.setInterval(updateCountdown, 1000);
    return () => window.clearInterval(interval);
  }, [isReady, onSegmentEnded, session]);

  useEffect(() => {
    if (!isReady || !startRequest) return;
    if (handledStartRequest.current === startRequest.requestId) return;
    const request = startRequest;
    handledStartRequest.current = request.requestId;

    const previousSession = session;

    async function startRequestedSprint() {
      if (previousSession.taskId !== null) {
        setTimerError("Pause the current sprint before starting another task.");
        onStartRequestFinished?.(request.taskId);
        return;
      }

      setActionPending(true);
      setTimerError(null);

      try {
        const durationSeconds = request.durationSeconds;
        const segmentStartedAt = Date.parse(request.startedAt);
        const endsAt = Date.parse(request.plannedEndAt);
        if (!Number.isFinite(segmentStartedAt) || !Number.isFinite(endsAt)) {
          throw new Error("The sprint start time returned by the server is invalid.");
        }

        setSession({
          mode: "focus",
          taskId: request.taskId,
          taskTitle: request.taskTitle,
          taskStatus: "in_progress",
          segmentId: request.segmentId,
          segmentStartedAt,
          isRunning: true,
          remainingSeconds: durationSeconds,
          durationSeconds,
          endsAt,
        });
      } catch (error) {
        setTimerError(getErrorMessage(error));
      } finally {
        setActionPending(false);
        onStartRequestFinished?.(request.taskId);
      }
    }

    void startRequestedSprint();
  }, [
    isReady,
    onSegmentEnded,
    onStartRequestFinished,
    session,
    startRequest,
  ]);

  useEffect(() => {
    if (!isReady || !completionRequest) return;
    if (completionRequest.taskId !== session.taskId) return;
    if (handledCompletionRequest.current === completionRequest.requestId) return;

    handledCompletionRequest.current = completionRequest.requestId;
    setActionPending(true);
    setTimerError(null);

    async function finishCompletedTask() {
      try {
        if (session.segmentId) {
          await endFocusSegment(session.segmentId);
          onSegmentEnded?.(
            session.taskId,
            getSegmentElapsedSeconds(session),
            "completed"
          );
        }
        setSession(createInitialSession());
        setSecondsLeft(0);
      } catch (error) {
        setTimerError(getErrorMessage(error));
        setSession((current) =>
          current.segmentId === session.segmentId
            ? {
                ...current,
                isRunning: false,
                remainingSeconds: getRemainingSeconds(current),
                endsAt: Date.now(),
              }
            : current
        );
      } finally {
        setActionPending(false);
      }
    }

    void finishCompletedTask();
  }, [completionRequest, isReady, onSegmentEnded, session]);

  const mins = String(Math.floor(secondsLeft / 60)).padStart(2, "0");
  const secs = String(secondsLeft % 60).padStart(2, "0");

  async function toggleTimer() {
    if (
      !isReady ||
      actionPending ||
      session.taskId === null
    ) {
      return;
    }
    setTimerError(null);
    setActionPending(true);

    try {
      if (!session.isRunning && session.segmentId) {
        await pauseFocusSegment(session.segmentId);
        onSegmentEnded?.(
          session.taskId,
          getSegmentElapsedSeconds(session),
          "active"
        );
        setSession(createInitialSession());
        return;
      }

      if (session.isRunning) {
        if (!session.segmentId) {
          throw new Error("The running task sprint has no focus segment.");
        }
        await pauseFocusSegment(session.segmentId);
        onSegmentEnded?.(
          session.taskId,
          getSegmentElapsedSeconds(session),
          "active"
        );
        setSession(createInitialSession());
      }
    } catch (error) {
      setTimerError(getErrorMessage(error));
    } finally {
      setActionPending(false);
    }
  }

  return (
    <div className="rounded-2xl border border-zinc-200/80 bg-white p-4 shadow-sm dark:border-zinc-800 dark:bg-zinc-900">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
          <Timer className="h-4 w-4 text-indigo-500" />
          Focus Sprint
        </div>
        {session.taskId && (
          <span className="rounded-lg bg-indigo-50 px-2.5 py-1 text-xs font-medium text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300">
            Task sprint
          </span>
        )}
      </div>

      <div className="my-3 flex items-baseline justify-between">
        <span className="font-mono text-3xl font-bold tracking-tight">
          {session.taskId ? `${mins}:${secs}` : "--:--"}
        </span>
        {session.taskId && (
          <button
            type="button"
            disabled={!isReady || actionPending}
            onClick={toggleTimer}
            className="flex h-9 w-9 items-center justify-center rounded-xl bg-indigo-600 text-white transition hover:bg-indigo-500 disabled:opacity-50"
            aria-label={session.isRunning ? "Pause task sprint" : "Retry pausing task sprint"}
            title={session.isRunning ? "Pause task sprint" : "Retry pause"}
          >
            <Pause className="h-4 w-4" />
          </button>
        )}
      </div>

      <p className="truncate text-xs text-zinc-500 dark:text-zinc-400">
        {session.taskTitle
          ? session.remainingSeconds === 0
            ? `Sprint finished · ${session.taskTitle}`
            : session.isRunning
              ? `Working on: ${session.taskTitle}`
              : `Paused · ${session.taskTitle}`
          : "Select a task to start or resume its sprint"}
      </p>
      {timerError && (
        <p
          role="alert"
          className="mt-2 text-xs text-rose-600 dark:text-rose-400"
        >
          {timerError}
        </p>
      )}
    </div>
  );
}
