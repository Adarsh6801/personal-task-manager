import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getTaskErrorMessage } from "@/lib/supabase/task-error";
import { TaskDashboard } from "@/components/TaskDashboard";
import type { Task } from "@/types/task";

export default async function HomePage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    redirect("/login");
  }

  const { data: tasks, error } = await supabase
    .from("tasks")
    .select("*")
    .order("created_at", { ascending: false });

  if (error) {
    throw new Error(getTaskErrorMessage(error));
  }

  return (
    <TaskDashboard
      initialTasks={tasks as Task[]}
      userEmail={user.email ?? "Owner"}
    />
  );
}
