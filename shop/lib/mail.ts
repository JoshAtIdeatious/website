type Mail = { subject: string; text: string; replyTo?: string; key?: string; attachment?: { filename: string; content: string } }

export const mailReady = (env = process.env) => Boolean(env.RESEND_API_KEY && env.SHOP_EMAIL && env.MAIL_FROM)

/** Emails the shop owner through Resend. Throws unless the email was accepted. */
export async function sendMail(m: Mail, env = process.env) {
  if (!mailReady(env)) throw new Error('Email isn’t set up')
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${env.RESEND_API_KEY}`, 'Content-Type': 'application/json',
      ...(m.key ? { 'Idempotency-Key': m.key } : {}),
    },
    body: JSON.stringify({
      from: env.MAIL_FROM, to: [env.SHOP_EMAIL], subject: m.subject.replace(/[\r\n]+/g, ' '), text: m.text,
      ...(m.replyTo ? { reply_to: m.replyTo } : {}),
      ...(m.attachment ? { attachments: [m.attachment] } : {}),
    }),
  })
  if (!res.ok) throw new Error(`Email failed: ${res.status} ${(await res.text()).slice(0, 200)}`)
}
