import type { IntervalUnit, ScheduleType } from './recurrence';

export interface Category {
  id: number;
  name: string;
}

export interface UserRef {
  id: number;
  name: string;
}

export interface Chore {
  id: number;
  title: string;
  notes: string;
  category_id: number | null;
  assignee_id: number | null;
  schedule_type: ScheduleType;
  interval_n: number;
  interval_unit: IntervalUnit;
  weekday: number | null;
  due_date: string;
  archived: boolean;
  last_done_at: string | null;
  last_done_by: string | null;
}

export interface Completion {
  id: number;
  user_id: number;
  user_name: string;
  completed_at: string;
  due_date_before: string;
  due_date_after: string;
}

export interface ChoreList {
  today: string;
  chores: Chore[];
  categories: Category[];
  users: UserRef[];
}

export interface ChoreDetail {
  today: string;
  chore: Chore;
  history: Completion[];
}

export interface CompleteResult {
  chore: Chore;
  completion: Completion;
}

/** Body of a 409: the chore as it is now, and who last completed it if that satisfied the due date asked for. */
export interface ConflictBody {
  error: 'conflict';
  chore: Chore;
  completed_by: string | null;
}
