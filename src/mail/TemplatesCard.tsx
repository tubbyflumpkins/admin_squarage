'use client'

import { useState } from 'react'
import Button from '@/kit/Button'
import Card from '@/kit/Card'
import EmailFrame from '@/kit/EmailFrame'
import Notice from '@/kit/Notice'
import Segmented from '@/kit/Segmented'
import Text from '@/kit/Text'
import { useToast } from '@/kit/Toast'
import { useAction } from '@/lib/useAction'
import { sendTestEmail } from './actions'
import type { TemplateName } from './samples'

type Template = { name: TemplateName; label: string; subject: string; html: string }

/**
 * The emails the studio sends, each shown rendered with an invented order, at the width of a phone or a desktop
 * reader, its subject above. "Send me a test" sends the sample to the signed-in user's own address.
 */
export default function TemplatesCard({ templates }: { templates: Template[] }) {
  const toast = useToast()
  const [name, setName] = useState<TemplateName>(templates[0].name)
  const [width, setWidth] = useState<'phone' | 'desktop'>('desktop')
  const test = useAction(sendTestEmail, { onDone: (data) => toast.show(data.message) })
  const current = templates.find((template) => template.name === name) ?? templates[0]
  return (
    <Card
      title="Templates"
      action={
        <Button variant="primary" size="sm" busy={test.busy} onClick={() => void test.run({ template: current.name })}>
          Send me a test
        </Button>
      }
    >
      <div className="flex flex-col gap-4">
        {/* Seven emails: the picker takes the card's width, the frame's width sits under it */}
        <div className="flex flex-col items-start gap-3">
          <div className="w-full">
            <Segmented
              label="Email"
              options={templates.map((template) => ({ value: template.name, label: template.label }))}
              value={name}
              onChange={(next) => {
                test.clear()
                setName(next)
              }}
            />
          </div>
          <Segmented
            label="Width"
            compact
            options={[
              { value: 'desktop', label: 'Desktop' },
              { value: 'phone', label: 'Phone' },
            ]}
            value={width}
            onChange={setWidth}
          />
        </div>
        {test.message && <Notice tone="danger">{test.message}</Notice>}
        <Text size="sm" tone="muted">
          Subject: {current.subject}
        </Text>
        <EmailFrame title={`${current.label} email`} html={current.html} width={width} />
        <Text size="sm" tone="muted">
          Shown with an invented order. A test goes to your own address and starts with [Test].
        </Text>
      </div>
    </Card>
  )
}
