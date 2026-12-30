import { randomBytes, randomUUID } from 'node:crypto'
import { createClient } from '@supabase/supabase-js'

/**
 * @typedef {Pick<import('../../../src/lib/server/database.types.js').Database['public']['Tables'], 'profiles' | 'canvases' | 'canvas_elements' | 'canvas_scenes' | 'canvas_members'>} SeedTables
 */

export const seedText = 'Canvas CI ready'

/**
 * @param {{ supabaseUrl: string, serviceKey: string, realtime: boolean }} options
 */
export async function seedCanvas({ supabaseUrl, serviceKey, realtime }) {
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

  /**
   * @template {keyof SeedTables} Table
   * @param {Table} table
   * @param {SeedTables[Table]['Insert']} row
   */
  async function insert(table, row) {
    const result = await supabase.from(table).insert(row)
    if (result.error) throw new Error(`Could not seed Canvas CI ${table}`)
  }

  /** @param {string} name */
  async function createUser(name) {
    const email = `canvas-${randomUUID()}@example.test`
    const password = randomBytes(32).toString('base64url')
    const { data, error } = await supabase.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      user_metadata: { name }
    })
    if (error || !data?.user?.id) {
      throw new Error('Could not create the disposable Canvas CI account')
    }
    const id = data.user.id
    await insert('profiles', { id, email, display_name: name })
    return { id, email, password }
  }

  const owner = await createUser('Canvas CI')
  const canvasId = randomUUID()
  await insert('canvases', {
    id: canvasId,
    title: 'Canvas CI fixture',
    created_by: owner.id,
    visibility: 'private'
  })
  await insert('canvas_elements', {
    canvas_id: canvasId,
    type: 'text',
    data: { text: seedText, fontSize: 24 },
    x: 220,
    y: 250,
    z: 0,
    created_by: owner.id,
    updated_by: owner.id
  })
  await insert('canvas_scenes', {
    canvas_id: canvasId,
    type: 'document',
    title: 'Canvas CI scene',
    x: 480,
    y: 250,
    settings: { preview: 'Disposable test scene' },
    created_by: owner.id,
    updated_by: owner.id
  })

  if (!realtime) return { canvasId, owner, supabase }

  const editor = await createUser('Canvas CI Editor')
  await insert('canvas_members', {
    canvas_id: canvasId,
    user_id: editor.id,
    role: 'editor',
    invited_by: owner.id
  })
  return { canvasId, owner, editor, supabase }
}
