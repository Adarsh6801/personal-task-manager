export function getTaskErrorMessage(error: {
  code?: string;
  message: string;
}) {
  if (error.code === "PGRST205") {
    return "The public.tasks table is missing. Run supabase/schema.sql in the Supabase SQL Editor, then reload the app.";
  }

  if (
    error.code === "42501" &&
    error.message.toLowerCase().includes("permission denied for table")
  ) {
    return "The authenticated role cannot access public.tasks. Run the latest supabase/schema.sql in the Supabase SQL Editor.";
  }

  return error.message;
}
