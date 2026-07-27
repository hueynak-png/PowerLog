export type ChatGPTSetRole = 'warmup' | 'top_single' | 'top_set' | 'backoff' | 'volume' | 'technique' | 'speed' | 'accessory' | 'amrap' | 'deload';
export interface ChatGPTSetPrescription { setRole: ChatGPTSetRole; setLabel?: string; sets: number; reps: number; targetRpe?: number; percentage?: number; weightKg?: number; restSeconds?: number; notes?: string; }
export interface ChatGPTExercise { name: string; liftFamily?: 'squat' | 'bench' | 'deadlift' | 'upper' | 'lower' | 'accessory' | 'other'; variation?: string; notes?: string; sets: ChatGPTSetPrescription[]; }
export interface ChatGPTTrainingDay { dayNumber: number; name: string; notes?: string; exercises: ChatGPTExercise[]; }
export interface ChatGPTTrainingWeek { weekNumber: number; name?: string; notes?: string; days: ChatGPTTrainingDay[]; }
export interface ChatGPTTrainingPlan { name: string; description?: string; durationWeeks: number; weeks: ChatGPTTrainingWeek[]; }
export interface ChatGPTPlanSyncRequest { schemaVersion: 1; source: 'chatgpt_project'; sourcePlanId: string; plan: ChatGPTTrainingPlan; }
export interface PendingChatGPTPlan { syncId: string; sourcePlanId: string; createdAt: string; status: 'pending'; plan: ChatGPTTrainingPlan; }
export interface ChatGPTPlanAck { status: 'imported'; localPlanId: string; savedWeekCount: number; }
