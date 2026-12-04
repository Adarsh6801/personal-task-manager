"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  endFocusSegment,
  extendTaskSprint,
  getActiveFocusSegment,
  pauseFocusSegment,
} from "@/app/actions/focus";
import type { TaskStatus } from "@/types/task";
import { Bell, BellRing, Pause, Plus, Timer } from "lucide-react";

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
const ALERTS_STORAGE_KEY = "focusflow.sprint-alerts-enabled";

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

function createExpiredSession(session: TimerSession): TimerSession {
  return {
    ...session,
    taskStatus: session.taskId ? "active" : null,
    segmentId: null,
    segmentStartedAt: null,
    isRunning: false,
    remainingSeconds: 0,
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

function playSprintAlarm(context: AudioContext) {
  const startAt = context.currentTime;
  [880, 660, 880, 660].forEach((frequency, index) => {
    const start = startAt + index * 0.45;
    const oscillator = context.createOscillator();
    const volume = context.createGain();
    oscillator.type = "sine";
    oscillator.frequency.value = frequency;
    volume.gain.setValueAtTime(0, start);
    volume.gain.linearRampToValueAtTime(0.18, start + 0.03);
    volume.gain.setValueAtTime(0.18, start + 0.2);
    volume.gain.linearRampToValueAtTime(0, start + 0.28);
    oscillator.connect(volume);
    volume.connect(context.destination);
    oscillator.start(start);
    oscillator.stop(start + 0.3);
  });
}

export function FocusTimer({
  startRequest,
  completionRequest,
  onStatusChange,
  onSegmentEnded,
  onTaskDurationChange,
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
  onTaskDurationChange?: (taskId: string, durationMinutes: number) => void;
  onStartRequestFinished?: (taskId: string) => void;
}) {
  const [session, setSession] = useState<TimerSession>(createInitialSession);
  const [secondsLeft, setSecondsLeft] = useState(0);
  const [isReady, setIsReady] = useState(false);
  const [actionPending, setActionPending] = useState(false);
  const [timerError, setTimerError] = useState<string | null>(null);
  const [customExtensionMinutes, setCustomExtensionMinutes] = useState("35");
  const [alertsEnabled, setAlertsEnabled] = useState(false);
  const [notificationPermission, setNotificationPermission] = useState<
    NotificationPermission | "unsupported"
  >("default");
  const [alertSetupMessage, setAlertSetupMessage] = useState<string | null>(null);
  const handledStartRequest = useRef<number | null>(null);
  const handledCompletionRequest = useRef<number | null>(null);
  const endingSegment = useRef<string | null>(null);
  const alertsEnabledRef = useRef(false);
  const audioContextRef = useRef<AudioContext | null>(null);
  const notificationRegistrationRef = useRef<ServiceWorkerRegistration | null>(
    null
  );

  useEffect(() => {
    try {
      const enabled =
        window.localStorage.getItem(ALERTS_STORAGE_KEY) === "true";
      alertsEnabledRef.current = enabled;
      setAlertsEnabled(enabled);
      setNotificationPermission(
        "Notification" in window ? Notification.permission : "unsupported"
      );
    } catch (error) {
      setTimerError(getErrorMessage(error));
    }
  }, []);

  useEffect(() => {
    function unlockAlarmAudio() {
      if (
        !alertsEnabledRef.current ||
        audioContextRef.current ||
        !window.AudioContext
      ) {
        return;
      }

      const context = new window.AudioContext();
      audioContextRef.current = context;
      void context.resume().catch((error: unknown) => {
        setTimerError(getErrorMessage(error));
      });
    }

    window.addEventListener("pointerdown", unlockAlarmAudio);
    return () => window.removeEventListener("pointerdown", unlockAlarmAudio);
  }, []);

  const notifySprintFinished = useCallback(
    async (taskId: string | null, taskTitle: string | null) => {
      if (!alertsEnabledRef.current) return;

      const failures: string[] = [];
      const context = audioContextRef.current;
      if (context) {
        try {
          if (context.state === "suspended") await context.resume();
          playSprintAlarm(context);
        } catch (error) {
          failures.push(`Sound alert failed: ${getErrorMessage(error)}`);
        }
      }

      if ("Notification" in window && Notification.permission === "granted") {
        try {
          const title = "Focus sprint complete";
          const body = taskTitle
            ? `Time is up for "${taskTitle}". Add time to continue or mark it complete.`
            : "Your focus sprint is complete.";
          const registration = notificationRegistrationRef.current;
          if (registration) {
            await registration.showNotification(title, {
              body,
              tag: `focusflow-${taskId ?? "sprint"}-${Date.now()}`,
              data: { url: "/" },
            });
          } else {
            const notification = new Notification(title, { body });
            notification.onclick = () => window.focus();
          }
        } catch (error) {
          failures.push(`Desktop notification failed: ${getErrorMessage(error)}`);
        }
      }

      if (failures.length > 0) setTimerError(failures.join(" "));
    },
    []
  );

  async function enableSprintAlerts() {
    setAlertSetupMessage(null);
    setTimerError(null);
    try {
      const AudioContextConstructor = window.AudioContext;
      if (AudioContextConstructor) {
        const context =
          audioContextRef.current ?? new AudioContextConstructor();
        audioContextRef.current = context;
        if (context.state === "suspended") await context.resume();
        playSprintAlarm(context);
      }

      alertsEnabledRef.current = true;
      setAlertsEnabled(true);
      window.localStorage.setItem(ALERTS_STORAGE_KEY, "true");

      let registrationError: string | null = null;
      if ("serviceWorker" in navigator) {
        try {
          notificationRegistrationRef.current =
            await navigator.serviceWorker.register("/sw.js");
        } catch (error) {
          registrationError = getErrorMessage(error);
        }
      }

      let permission: NotificationPermission | "unsupported" =
        "Notification" in window ? Notification.permission : "unsupported";
      if (permission === "default") {
        permission = await Notification.requestPermission();
      }
      setNotificationPermission(permission);

      if (permission === "denied") {
        setAlertSetupMessage(
          "Sound is enabled, but desktop notifications are blocked. Allow notifications for this site in your browser settings."
        );
      } else if (permission === "unsupported") {
        setAlertSetupMessage(
          "Sound is enabled. This browser does not support desktop notifications."
        );
      } else if (permission !== "granted") {
        setAlertSetupMessage(
          "Sound is enabled. Allow notifications in the browser prompt for desktop popups."
        );
      } else {
        const registration = notificationRegistrationRef.current;
        if (registration) {
          await registration.showNotification("FocusFlow alerts enabled", {
            body: "You will be notified when a task sprint ends.",
            tag: "focusflow-alerts-test",
          });
        } else if ("Notification" in window && permission === "granted") {
          new Notification("FocusFlow alerts enabled", {
            body: "You will be notified when a task sprint ends.",
          });
        }
        setAlertSetupMessage(
          registrationError
            ? `Sound is enabled, but service worker registration failed: ${registrationError}`
            : "Alerts enabled. The test sound should have played."
        );
      }
    } catch (error) {
      setTimerError(getErrorMessage(error));
    }
  }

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

      const awaitingExtension =
        restored.taskId !== null &&
        !restored.isRunning &&
        restored.remainingSeconds === 0 &&
        restored.segmentId === null;
      if (!restored.taskId || (!restored.isRunning && !awaitingExtension)) {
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

      if (
        activeLookupSucceeded &&
        !activeSegmentFound &&
        restored.isRunning
      ) {
        restored = createInitialSession();
      }

      if (cancelled) return;

      let expiredSegmentId: string | null = null;
      let expiredTaskId: string | null = null;
      let expiredTaskTitle: string | null = null;
      let expiredSegmentSeconds = 0;
      if (restored.isRunning && getRemainingSeconds(restored) === 0) {
        expiredSegmentId = restored.segmentId;
        expiredTaskId = restored.taskId;
        expiredTaskTitle = restored.taskTitle;
        expiredSegmentSeconds = getSegmentElapsedSeconds(restored);
        restored = { ...restored, isRunning: false, remainingSeconds: 0 };
      }

      setSession(restored);
      setSecondsLeft(getRemainingSeconds(restored));
      setIsReady(true);

      if (expiredSegmentId) {
        void notifySprintFinished(expiredTaskId, expiredTaskTitle);
        pauseFocusSegment(expiredSegmentId)
          .then(() => {
            onSegmentEnded?.(expiredTaskId, expiredSegmentSeconds, "active");
            setSession((current) =>
              current.segmentId === expiredSegmentId
                ? createExpiredSession(current)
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
  }, [notifySprintFinished, onSegmentEnded]);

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
        void notifySprintFinished(session.taskId, session.taskTitle);
        pauseFocusSegment(session.segmentId)
          .then(() => {
            onSegmentEnded?.(
              session.taskId,
              getSegmentElapsedSeconds(session),
              "active"
            );
            setSession((current) =>
              current.segmentId === session.segmentId
                ? createExpiredSession(current)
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
  }, [isReady, notifySprintFinished, onSegmentEnded, session]);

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
        setSession(
          session.remainingSeconds === 0
            ? createExpiredSession(session)
            : createInitialSession()
        );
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
        setSession(
          getRemainingSeconds(session) === 0
            ? createExpiredSession(session)
            : createInitialSession()
        );
      }
    } catch (error) {
      setTimerError(getErrorMessage(error));
    } finally {
      setActionPending(false);
    }
  }

  async function extendSprint(additionalMinutes: number) {
    if (
      !session.taskId ||
      session.remainingSeconds !== 0 ||
      session.isRunning ||
      session.segmentId !== null ||
      actionPending
    ) {
      return;
    }

    setActionPending(true);
    setTimerError(null);
    try {
      const extended = await extendTaskSprint(
        session.taskId,
        additionalMinutes
      );
      const segmentStartedAt = Date.parse(extended.started_at);
      const endsAt = Date.parse(extended.planned_end_at);
      if (
        !Number.isFinite(segmentStartedAt) ||
        !Number.isFinite(endsAt) ||
        endsAt <= segmentStartedAt
      ) {
        throw new Error("The extended sprint returned invalid timestamps.");
      }

      setSession({
        ...session,
        taskStatus: "in_progress",
        segmentId: extended.id,
        segmentStartedAt,
        isRunning: true,
        remainingSeconds: extended.duration_seconds,
        durationSeconds: extended.duration_seconds,
        endsAt,
      });
      setSecondsLeft(extended.duration_seconds);
      onTaskDurationChange?.(session.taskId, extended.duration_minutes);
    } catch (error) {
      setTimerError(getErrorMessage(error));
    } finally {
      setActionPending(false);
    }
  }

  function handleCustomExtension(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const additionalMinutes = Number(customExtensionMinutes);
    if (
      !Number.isSafeInteger(additionalMinutes) ||
      additionalMinutes < 1 ||
      additionalMinutes > 1440
    ) {
      setTimerError("Enter an extension between 1 and 1440 minutes.");
      return;
    }
    void extendSprint(additionalMinutes);
  }

  return (
    <div className="rounded-2xl border border-zinc-200/80 bg-white p-4 shadow-sm dark:border-zinc-800 dark:bg-zinc-900">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
          <Timer className="h-4 w-4 text-indigo-500" />
          Focus Sprint
        </div>
        <div className="flex items-center gap-2">
          {session.taskId && (
            <span className="rounded-lg bg-indigo-50 px-2.5 py-1 text-xs font-medium text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300">
              Task sprint
            </span>
          )}
          <button
            type="button"
            onClick={() => void enableSprintAlerts()}
            className="flex items-center gap-1 rounded-lg border border-zinc-200 px-2 py-1.5 text-[11px] font-medium text-zinc-600 transition hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
            aria-label={
              alertsEnabled ? "Test sprint alert" : "Enable sprint alerts"
            }
            title={
              alertsEnabled
                ? "Play a test sound and notification"
                : "Enable sound and desktop notifications"
            }
          >
            {alertsEnabled ? (
              <BellRing className="h-3.5 w-3.5 text-indigo-500" />
            ) : (
              <Bell className="h-3.5 w-3.5" />
            )}
            {alertsEnabled ? "Test alert" : "Enable alerts"}
          </button>
        </div>
      </div>

      <p
        aria-live="polite"
        className="mt-2 text-[11px] text-zinc-500 dark:text-zinc-400"
      >
        {alertSetupMessage ??
          (alertsEnabled
            ? notificationPermission === "denied"
              ? "Sound is enabled; allow browser notifications for desktop popups."
              : "Sound and desktop alerts are enabled."
            : "Enable alerts to hear a sound and get a desktop popup when time is up.")}
      </p>

      <div className="my-3 flex items-baseline justify-between">
        <span className="font-mono text-3xl font-bold tracking-tight">
          {session.taskId ? `${mins}:${secs}` : "--:--"}
        </span>
        {session.taskId && (session.isRunning || session.segmentId !== null) && (
          <button
            type="button"
            disabled={!isReady || actionPending}
            onClick={toggleTimer}
            className="flex h-9 w-9 items-center justify-center rounded-xl bg-indigo-600 text-white transition hover:bg-indigo-500 disabled:opacity-50"
            aria-label={
              session.isRunning ? "Pause task sprint" : "Retry pausing task sprint"
            }
            title={session.isRunning ? "Pause task sprint" : "Retry pause"}
          >
            <Pause className="h-4 w-4" />
          </button>
        )}
      </div>

      <p className="truncate text-xs text-zinc-500 dark:text-zinc-400">
        {session.taskTitle
          ? session.remainingSeconds === 0
            ? `Estimate reached · ${session.taskTitle}`
            : session.isRunning
              ? `Working on: ${session.taskTitle}`
              : `Paused · ${session.taskTitle}`
          : "Select a task to start or resume its sprint"}
      </p>
      {session.taskId &&
        session.remainingSeconds === 0 &&
        !session.isRunning &&
        session.segmentId === null && (
          <div className="mt-4 border-t border-zinc-100 pt-3 dark:border-zinc-800">
            <p className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
              Estimate reached. Add time to keep working; completed focus time is saved.
            </p>
            <div className="mt-2 flex flex-wrap gap-2">
              {[5, 15, 35].map((minutes) => (
                <button
                  key={minutes}
                  type="button"
                  disabled={actionPending}
                  onClick={() => void extendSprint(minutes)}
                  className="rounded-lg border border-indigo-200 px-2.5 py-1.5 text-xs font-medium text-indigo-700 transition hover:bg-indigo-50 disabled:opacity-50 dark:border-indigo-900 dark:text-indigo-300 dark:hover:bg-indigo-950/60"
                >
                  <Plus className="mr-1 inline h-3 w-3" />
                  {minutes} min
                </button>
              ))}
            </div>
            <form
              onSubmit={handleCustomExtension}
              className="mt-2 flex items-center gap-2"
            >
              <label
                htmlFor="sprint-extension-minutes"
                className="text-xs text-zinc-500 dark:text-zinc-400"
              >
                Custom:
              </label>
              <input
                id="sprint-extension-minutes"
                type="number"
                min="1"
                max="1440"
                step="1"
                required
                value={customExtensionMinutes}
                onChange={(event) =>
                  setCustomExtensionMinutes(event.target.value)
                }
                aria-label="Additional sprint minutes"
                className="w-20 rounded-lg border border-zinc-200 bg-white px-2 py-1.5 text-xs outline-none focus:border-indigo-500 dark:border-zinc-700 dark:bg-zinc-950"
              />
              <button
                type="submit"
                disabled={actionPending}
                className="rounded-lg bg-indigo-600 px-2.5 py-1.5 text-xs font-medium text-white transition hover:bg-indigo-500 disabled:opacity-50"
              >
                Add time &amp; continue
              </button>
            </form>
          </div>
        )}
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
