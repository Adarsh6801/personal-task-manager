"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { getTaskErrorMessage } from "@/lib/supabase/task-error";

async function getAuthenticatedClient() {
  const supabase = await createClient();
  const {
    data: { user },
    error,
  } = await supabase.auth.getUser();

  if (error) throw new Error(error.message);
  if (!user) throw new Error("Unauthorized");

  return { supabase, user };
}

export async function startTaskSprint(taskId: string) {
  if (!taskId) throw new Error("A task is required to start a task sprint.");

  const { supabase } = await getAuthenticatedClient();
  const { data, error } = await supabase.rpc("start_task_sprint", {
    p_task_id: taskId,
  });

  if (error) throw new Error(error.message);

  const entries = data as
    | {
        segment_id: string;
        started_at: string;
        planned_end_at: string;
      }[]
    | null;
  const entry = entries?.[0];
  if (!entry) throw new Error("The task sprint could not be started.");

  revalidatePath("/");
  return {
    id: entry.segment_id,
    started_at: entry.started_at,
    planned_end_at: entry.planned_end_at,
  };
}

export async function resumeTaskSprint(taskId: string) {
  const { supabase } = await getAuthenticatedClient();
  const { data, error } = await supabase.rpc("resume_task_sprint", {
    p_task_id: taskId,
  });

  if (error) throw new Error(error.message);

  const entries = data as
    | {
        segment_id: string;
        started_at: string;
        planned_end_at: string;
        remaining_seconds: number | string;
      }[]
    | null;
  const entry = entries?.[0];
  if (!entry) throw new Error("The task sprint could not be resumed.");

  const durationSeconds = Number(entry.remaining_seconds);
  if (!Number.isSafeInteger(durationSeconds) || durationSeconds < 1) {
    throw new Error("The task sprint returned an invalid remaining duration.");
  }

  revalidatePath("/");
  return {
    id: entry.segment_id,
    started_at: entry.started_at,
    planned_end_at: entry.planned_end_at,
    duration_seconds: durationSeconds,
  };
}

export async function extendTaskSprint(taskId: string, additionalMinutes: number) {
  if (
    !taskId ||
    !Number.isSafeInteger(additionalMinutes) ||
    additionalMinutes < 1 ||
    additionalMinutes > 1440
  ) {
    throw new Error("Choose an extension between 1 and 1440 minutes.");
  }

  const { supabase } = await getAuthenticatedClient();
  const { data, error } = await supabase.rpc("extend_task_sprint", {
    p_task_id: taskId,
    p_additional_minutes: additionalMinutes,
  });

  if (error) throw new Error(error.message);

  const entries = data as
    | {
        segment_id: string;
        started_at: string;
        planned_end_at: string;
        remaining_seconds: number | string;
        duration_minutes: number;
      }[]
    | null;
  const entry = entries?.[0];
  if (!entry) throw new Error("The task sprint could not be extended.");

  const durationSeconds = Number(entry.remaining_seconds);
  if (
    !Number.isSafeInteger(durationSeconds) ||
    durationSeconds < 1 ||
    !Number.isSafeInteger(entry.duration_minutes) ||
    entry.duration_minutes < 1
  ) {
    throw new Error("The task sprint returned invalid duration values.");
  }

  revalidatePath("/");
  return {
    id: entry.segment_id,
    started_at: entry.started_at,
    planned_end_at: entry.planned_end_at,
    duration_seconds: durationSeconds,
    duration_minutes: entry.duration_minutes,
  };
}

export async function getActiveFocusSegment() {
  const { supabase, user } = await getAuthenticatedClient();
  const { data: entry, error } = await supabase
    .from("focus_time_entries")
    .select("id, task_id, started_at, planned_end_at")
    .eq("user_id", user.id)
    .is("ended_at", null)
    .maybeSingle();

  if (error) throw new Error(error.message);
  if (!entry) return null;

  let taskTitle: string | null = null;
  let durationSeconds = Math.max(
    1,
    Math.floor(
      (Date.parse(entry.planned_end_at) - Date.parse(entry.started_at)) / 1000
    )
  );

  if (entry.task_id) {
    const { data: task, error: taskError } = await supabase
      .from("tasks")
      .select("title, duration_minutes, status")
      .eq("id", entry.task_id)
      .eq("user_id", user.id)
      .single();

    if (taskError) throw new Error(getTaskErrorMessage(taskError));
    taskTitle = task.title;
    durationSeconds = task.duration_minutes * 60;

    if (task.status === "completed") {
      await endFocusSegment(entry.id);
      return null;
    }

    if (task.status !== "in_progress") {
      const { error: statusError } = await supabase
        .from("tasks")
        .update({ status: "in_progress" })
        .eq("id", entry.task_id)
        .eq("user_id", user.id);
      if (statusError) throw new Error(getTaskErrorMessage(statusError));
    }
  }

  return {
    id: entry.id,
    taskId: entry.task_id,
    taskTitle,
    taskStatus: entry.task_id ? ("in_progress" as const) : null,
    startedAt: entry.started_at,
    plannedEndAt: entry.planned_end_at,
    durationSeconds,
  };
}

export async function pauseFocusSegment(segmentId: string) {
  const { supabase } = await getAuthenticatedClient();
  const { error } = await supabase.rpc("pause_task_sprint", {
    p_segment_id: segmentId,
  });

  if (error) throw new Error(error.message);
  revalidatePath("/");
}

export async function endFocusSegment(segmentId: string) {
  const { supabase, user } = await getAuthenticatedClient();
  const { error } = await supabase
    .from("focus_time_entries")
    .update({ ended_at: new Date().toISOString() })
    .eq("id", segmentId)
    .eq("user_id", user.id)
    .is("ended_at", null);

  if (error) throw new Error(error.message);
}

export async function getTaskFocusProgress() {
  const { supabase } = await getAuthenticatedClient();
  const { data, error } = await supabase.rpc("get_task_focus_progress");

  if (error) throw new Error(error.message);

  const progress: Record<string, number> = {};
  const entries = (data ?? []) as {
    task_id: string;
    focused_seconds: number | string;
  }[];
  for (const entry of entries) {
    const seconds = Number(entry.focused_seconds);
    if (Number.isFinite(seconds)) progress[entry.task_id] = seconds;
  }
  return progress;
}

export async function getFocusAnalytics() {
  const { supabase } = await getAuthenticatedClient();
  const now = Date.now();
  const periodStart = now - 30 * 24 * 60 * 60 * 1000;
  const cutoff = new Date(periodStart).toISOString();
  const entries: {
    category: string;
    started_at: string;
    planned_end_at: string;
    ended_at: string | null;
  }[] = [];

  for (let offset = 0; ; offset += 1000) {
    const { data, error } = await supabase
      .from("focus_time_entries")
      .select("category, started_at, planned_end_at, ended_at")
      .not("task_id", "is", null)
      .gte("planned_end_at", cutoff)
      .order("started_at", { ascending: false })
      .range(offset, offset + 999);

    if (error) throw new Error(error.message);
    entries.push(...data);
    if (data.length < 1000) break;
  }

  const totals = new Map<string, number>();

  for (const entry of entries) {
    const startedAt = Date.parse(entry.started_at);
    const plannedEndAt = Date.parse(entry.planned_end_at);
    const actualEndAt = entry.ended_at ? Date.parse(entry.ended_at) : now;
    const countedStart = Math.max(startedAt, periodStart);
    const countedEnd = Math.min(actualEndAt, plannedEndAt, now);
    const seconds = Math.max(0, Math.floor((countedEnd - countedStart) / 1000));

    if (seconds > 0) {
      totals.set(entry.category, (totals.get(entry.category) ?? 0) + seconds);
    }
  }

  const categories = [...totals.entries()]
    .map(([category, seconds]) => ({ category, seconds }))
    .sort((a, b) => b.seconds - a.seconds);

  return {
    totalSeconds: categories.reduce((total, category) => total + category.seconds, 0),
    categories,
  };
}

export async function getTodayFocusTime(dayStart: string, dayEnd: string) {
  const startAt = Date.parse(dayStart);
  const endAt = Date.parse(dayEnd);
  if (
    !Number.isFinite(startAt) ||
    !Number.isFinite(endAt) ||
    endAt <= startAt ||
    endAt - startAt > 26 * 60 * 60 * 1000
  ) {
    throw new Error("The requested local day is invalid.");
  }

  const { supabase, user } = await getAuthenticatedClient();
  let totalSeconds = 0;

  for (let offset = 0; ; offset += 1000) {
    const { data, error } = await supabase
      .from("focus_time_entries")
      .select("started_at, planned_end_at, ended_at")
      .eq("user_id", user.id)
      .not("task_id", "is", null)
      .not("ended_at", "is", null)
      .lt("started_at", new Date(endAt).toISOString())
      .gt("ended_at", new Date(startAt).toISOString())
      .order("started_at", { ascending: true })
      .range(offset, offset + 999);

    if (error) throw new Error(error.message);

    for (const entry of data) {
      if (!entry.ended_at) continue;
      const startedAt = Date.parse(entry.started_at);
      const endedAt = Date.parse(entry.ended_at);
      const plannedEndAt = Date.parse(entry.planned_end_at);
      const countedStart = Math.max(startedAt, startAt);
      const countedEnd = Math.min(endedAt, plannedEndAt, endAt);
      totalSeconds += Math.max(
        0,
        Math.floor((countedEnd - countedStart) / 1000)
      );
    }

    if (data.length < 1000) break;
  }

  return totalSeconds;
}
