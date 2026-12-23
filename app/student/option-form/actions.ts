'use server'

import { revalidatePath } from 'next/cache'
import { createClient } from '@/lib/supabase/server'
import {
  mapSaveOptionsError,
  parseSaveOptionsResult,
  validateOptionPreferencesInput,
  type SaveOptionsResult,
} from '@/lib/cap-options'

export async function saveOptionPreferences(input: { courseIds: unknown; mode: unknown }): Promise<SaveOptionsResult> {
  const supabase = await createClient()
  const { data: { user }, error: authError } = await supabase.auth.getUser()
  if (authError || !user) return { ok: false, message: 'Your session has expired. Sign in again to continue.' }

  const validation = validateOptionPreferencesInput(input)
  if (!validation.ok) return validation

  const { data, error } = await supabase.rpc('save_cap_options', {
    p_course_ids: validation.courseIds,
    p_mode: validation.mode,
  })

  if (error) return { ok: false, message: mapSaveOptionsError(error.message) }

  revalidatePath('/student/option-form')
  revalidatePath('/student/cap-registration')

  return parseSaveOptionsResult(data, validation.mode)
}
