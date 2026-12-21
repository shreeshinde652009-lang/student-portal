'use server'

import { revalidatePath } from 'next/cache'
import { createClient } from '@/lib/supabase/server'
import {
  MAX_OPTION_PREFERENCES,
  type SaveOptionsMode,
  type SaveOptionsResult,
} from '@/lib/cap-options'

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function failed(message: string): SaveOptionsResult {
  return { ok: false, message }
}

function rpcErrorMessage(errorMessage: string) {
  const message = errorMessage.toLowerCase()
  if (message.includes('authentication required')) return 'Your session has expired. Sign in again to continue.'
  if (message.includes('maximum of 20')) return `You can select a maximum of ${MAX_OPTION_PREFERENCES} preferences.`
  if (message.includes('registration not found')) return 'We could not find a CAP registration linked to your account. Refresh the page and try again.'
  if (message.includes('only submitted registrations can edit options')) return 'Your CAP registration must be submitted before preferences can be saved.'
  if (message.includes('currently disabled')) return 'CAP is currently disabled. Preferences cannot be saved right now.'
  if (message.includes('option form is not open')) return 'The CAP Option Form is not currently open. Check the Option Form schedule.'
  if (message.includes('choose distinct courses')) return 'One or more selected preferences are no longer available. Remove them and try again.'
  return 'Your preferences could not be saved. Please refresh the page and try again.'
}

export async function saveOptionPreferences(input: { courseIds: unknown; mode: unknown }): Promise<SaveOptionsResult> {
  const supabase = await createClient()
  const { data: { user }, error: authError } = await supabase.auth.getUser()
  if (authError || !user) return failed('Your session has expired. Sign in again to continue.')

  const courseIds = input && typeof input === 'object' ? input.courseIds : null
  const mode = input && typeof input === 'object' ? input.mode : null

  if (mode !== 'draft' && mode !== 'final') return failed('Invalid request. Refresh the page and try again.')
  if (!Array.isArray(courseIds) || courseIds.length === 0) return failed('Select at least one preference before saving.')
  if (courseIds.length > MAX_OPTION_PREFERENCES) return failed(`You can select a maximum of ${MAX_OPTION_PREFERENCES} preferences.`)
  if (!courseIds.every((id): id is string => typeof id === 'string' && uuidPattern.test(id))) {
    return failed('One or more selected preferences are invalid. Refresh the page and try again.')
  }
  const uniqueIds = Array.from(new Set(courseIds))
  if (uniqueIds.length !== courseIds.length) return failed('Duplicate preferences are not allowed.')

  const { data: application, error: applicationError } = await supabase
    .from('applications')
    .select('id')
    .eq('user_id', user.id)
    .eq('course_name', 'Linux CS')
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle()

  if (applicationError) return failed('We could not verify your application right now. Refresh the page and try again.')
  if (!application) return failed('No eligible application was found for your account.')

  const { data: registration, error: registrationError } = await supabase
    .from('cap_registrations')
    .select('id, status')
    .eq('application_id', application.id)
    .maybeSingle()

  if (registrationError) return failed('We could not verify your CAP registration right now. Refresh the page and try again.')
  if (!registration) return failed('Submit your CAP registration before saving preferences.')
  if (registration.status !== 'submitted') {
    return failed(registration.status === 'locked'
      ? 'Your CAP registration is locked, so preferences cannot be changed.'
      : 'Submit your CAP registration before saving preferences.')
  }

  const { data: savedCount, error: saveError } = await supabase.rpc('save_cap_options', {
    p_registration_id: registration.id,
    p_course_ids: uniqueIds,
  })

  if (saveError) return failed(rpcErrorMessage(saveError.message))

  revalidatePath('/student/option-form')

  const resolvedMode: SaveOptionsMode = mode
  return {
    ok: true,
    mode: resolvedMode,
    savedCount: typeof savedCount === 'number' ? savedCount : uniqueIds.length,
    savedAt: new Date().toISOString(),
  }
}
