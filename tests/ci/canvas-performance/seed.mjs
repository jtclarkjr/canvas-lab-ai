import { randomUUID } from 'node:crypto'
import { createClient } from '@supabase/supabase-js'

/**
 * @typedef {Pick<import('../../../src/lib/server/database.types.js').Database['public']['Tables'], 'profiles' | 'canvases' | 'canvas_elements' | 'canvas_scenes'>} SeedTables
 */

export const seedText = 'Canvas CI ready'

/**
 * @param {{ supabaseUrl: string, serviceKey: string, email: string, password: string }} options
 * @returns {Promise<{ canvasId: string }>}
 */
export async function seedCanvas({ supabaseUrl, serviceKey, email, password }) {
  const url = URL.canParse(supabaseUrl) ? new URL(supabaseUrl) : null
  if (
    !url ||
    url.protocol !== 'http:' ||
    !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) ||
    url.username ||
    url.password
  ) {
    throw new Error('Canvas CI fixture requires a local Supabase API')
  }

  const supabase = createClient(url.origin, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false }
  })

  const { data, error } = await supabase.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    user_metadata: { name: 'Canvas CI' }
  })
  if (error || !data?.user?.id) {
    throw new Error('Could not create the disposable Canvas CI account')
  }
  const userId = data.user.id
  const canvasId = randomUUID()

  /**
   * @template {keyof SeedTables} Table
   * @param {Table} table
   * @param {SeedTables[Table]['Insert']} row
   */
  async function insert(table, row) {
    const result = await supabase.from(table).insert(row)
    if (result.error) throw new Error(`Could not seed Canvas CI ${table}`)
  }

  await insert('profiles', { id: userId, email, display_name: 'Canvas CI' })
  await insert('canvases', {
    id: canvasId,
    title: 'Canvas CI fixture',
    created_by: userId,
    visibility: 'private'
  })
  await insert('canvas_elements', {
    canvas_id: canvasId,
    type: 'text',
    data: { text: seedText, fontSize: 24 },
    x: 220,
    y: 250,
    z: 0,
    created_by: userId,
    updated_by: userId
  })
  await insert('canvas_scenes', {
    canvas_id: canvasId,
    type: 'document',
    title: 'Canvas CI scene',
    x: 480,
    y: 250,
    settings: { preview: 'Disposable test scene' },
    created_by: userId,
    updated_by: userId
  })

  return { canvasId }
}
