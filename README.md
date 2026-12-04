# FocusFlow — Personal Task Manager (Next.js + Supabase)

A modern, single-user personal task manager built with **Next.js 15 (App Router)**, **TypeScript**, **Tailwind CSS**, and **Supabase (Auth + Postgres RLS)**.

## Features
- **Single-User Auth (No Registration):** Only `/login` exists. Your default user is seeded via script, and public signups are disabled in Supabase.
- **Instant Task Capture & Completion:** Optimistic UI updates backed by Next.js Server Actions and Supabase Postgres.
- **Smart Filters & Search:** Filter by All, Active, Today, or Completed, plus `Cmd/Ctrl + K` quick focus.
- **Task Focus Sprints:** Every sprint belongs to a task. Pause one task and resume another later; each task's remaining time is calculated from its recorded focus sessions, even after a refresh.
- **Sprint Extensions:** When a task reaches its estimate, extend it by a preset or custom number of minutes and continue. The estimate grows while completed focus time remains recorded.
- **Sprint Alerts:** Enable browser notifications and sound from the focus timer. Keep the app open in a browser window for desktop alerts when switching to another application.
- **Daily Focus Total:** See total task focus time for the current local day across all tasks; paused time is excluded.
- **Work Analytics:** Review actual focus time by task category for the last 30 days; pauses and breaks are excluded.
- **Task Progress:** Per-task bars show recorded focus time against the task's planned duration; completed tasks show 100%.
- **Dark Mode & Pinned Tasks:** Pin priority tasks to the top and toggle light/dark themes.

## Setup
1. Install dependencies:
   ```bash
   npm install
   ```
2. Copy `.env.local.example` to `.env.local` and replace the placeholders. Get the **Project URL** and **publishable key** from **Supabase Dashboard → Project Settings → API**:
   ```env
   NEXT_PUBLIC_SUPABASE_URL=https://your-project-id.supabase.co
   NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=your-publishable-key
   ```
   Also fill in a secret key and default user credentials for the seed script. Keep the secret key server-side; never expose it in client code. Restart `npm run dev` after saving `.env.local`.
3. Run `supabase/schema.sql` in the **SQL Editor of the same Supabase project configured in `.env.local`**. This creates `public.tasks`, `public.focus_time_entries`, their RLS policies and permissions, and the functions used for atomic sprint start, pause, resume, extension, and focus-time progress. Rerun it after schema changes.
4. Disable public signups in **Supabase Dashboard → Authentication → Providers → Email** (toggle off "Allow new users to sign up" after seeding, or disable public signups in Auth settings).
5. Seed your default user:
   ```bash
   npm run seed:user
   ```
6. Start the app:
   ```bash
   npm run dev
   ```
