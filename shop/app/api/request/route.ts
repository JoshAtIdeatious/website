import { cleanFrom } from '../../../lib/orders.ts'
import { sendMail } from '../../../lib/mail.ts'

const MAX_FILE = 3_000_000
const fail = (status: number, error: string) => Response.json({ error }, { status })

export async function POST(request: Request) {
  const form = await request.formData().catch(() => null)
  if (!form) return fail(400, 'That didn’t come through. Try again.')
  const get = (k: string, max = 200) => String(form.get(k) ?? '').trim().slice(0, max)
  if (get('website')) return Response.json({ ok: true })               // hidden field: only bots fill it in

  const place = get('place'), email = get('email'), file = form.get('file')
  if (!place) return fail(400, 'Tell us which place the map should show.')
  if (!/^\S+@\S+\.\S+$/.test(email)) return fail(400, 'Check your email address so we can write back.')
  const upload = file instanceof File && file.size > 0 ? file : null
  if (upload && !/\.(gpx|kml|geojson)$/i.test(upload.name)) return fail(400, 'That file isn’t a GPX, KML or GeoJSON.')
  if (upload && upload.size > MAX_FILE) return fail(400, 'That file is over 3 MB. Leave it out and we’ll ask for it by email.')

  try {
    await sendMail({
      subject: `Custom map request: ${place}`,
      replyTo: email,
      text: [`Place: ${place}`, `Size: ${get('size') || 'not sure'}`, `Name: ${get('name') || 'not given'}`, `Email: ${email}`,
        `Came from: ${cleanFrom(form.get('from'))}`, `\n${get('notes', 4000) || 'No notes.'}`].join('\n'),
      attachment: upload ? { filename: upload.name, content: Buffer.from(await upload.arrayBuffer()).toString('base64') } : undefined,
    })
    return Response.json({ ok: true })
  } catch (e) {
    console.error('request', e)
    return fail(502, 'Your request didn’t send. Nothing is lost: try again in a minute.')
  }
}
