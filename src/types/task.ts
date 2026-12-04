export type TaskStatus = "todo" | "active" | "in_progress" | "completed";
export type TaskPriority = "low" | "medium" | "high" | "urgent";

export interface Task {
  id: string;
  user_id: string;
  title: string;
  description: string | null;
  status: TaskStatus;
  priority: TaskPriority;
  category: string;
  duration_minutes: number;
  due_date: string | null;
  is_pinned: boolean;
  completed_at: string | null;
  created_at: string;
  updated_at: string;
}
