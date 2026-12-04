"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { getTaskErrorMessage } from "@/lib/supabase/task-error";
import type { TaskPriority, TaskStatus } from "@/types/task";

export async function createTask(formData: {
  title: string;
  description?: string;
  priority?: TaskPriority;
  category?: string;
  duration_minutes: number;
  due_date?: string | null;
}) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) throw new Error("Unauthorized");
  if (
    !Number.isSafeInteger(formData.duration_minutes) ||
    formData.duration_minutes < 1 ||
    formData.duration_minutes > 2_147_483_647
  ) {
    throw new Error("Duration must be a positive whole number of minutes.");
  }

  const { data, error } = await supabase
    .from("tasks")
    .insert({
      user_id: user.id,
      title: formData.title.trim(),
      description: formData.description?.trim() || null,
      priority: formData.priority ?? "medium",
      category: formData.category?.trim() || "General",
      duration_minutes: formData.duration_minutes,
      due_date: formData.due_date || null,
      status: "todo",
    })
    .select()
    .single();

  if (error) throw new Error(getTaskErrorMessage(error));
  revalidatePath("/");
  return data;
}

export async function updateTaskStatus(id: string, status: TaskStatus) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) throw new Error("Unauthorized");

  const { data, error } = await supabase
    .from("tasks")
    .update({ status })
    .eq("id", id)
    .eq("user_id", user.id)
    .select()
    .single();

  if (error) throw new Error(getTaskErrorMessage(error));
  revalidatePath("/");
  return data;
}

export async function togglePinTask(id: string, isPinned: boolean) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) throw new Error("Unauthorized");

  const { error } = await supabase
    .from("tasks")
    .update({ is_pinned: !isPinned })
    .eq("id", id)
    .eq("user_id", user.id);

  if (error) throw new Error(getTaskErrorMessage(error));
  revalidatePath("/");
}

export async function deleteTask(id: string) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) throw new Error("Unauthorized");

  const { error } = await supabase
    .from("tasks")
    .delete()
    .eq("id", id)
    .eq("user_id", user.id);

  if (error) throw new Error(getTaskErrorMessage(error));
  revalidatePath("/");
}
