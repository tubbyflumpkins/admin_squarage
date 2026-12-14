'use client'

import { useRef } from 'react'
import Button from './Button'

/**
 * A Button that opens the browser's file picker, such as "Add photos". The file input is hidden and out of the
 * Tab order; the files picked go to `onFiles` as an array, and the input is emptied after each pick, so the same
 * file can be picked again. `accept` is the input's own ("image/*", "image/png,image/jpeg"); `multiple` lets
 * several be picked at once; `size` is the Button's (`sm` in a card's title row). Picking nothing (the picker
 * cancelled) calls nothing.
 */
export default function FilePicker({
  label,
  accept,
  multiple = false,
  disabled = false,
  size = 'md',
  onFiles,
}: {
  label: string
  accept: string
  multiple?: boolean
  disabled?: boolean
  size?: 'md' | 'sm'
  onFiles: (files: File[]) => void
}) {
  const input = useRef<HTMLInputElement>(null)
  return (
    <>
      <Button size={size} disabled={disabled} onClick={() => input.current?.click()}>
        {label}
      </Button>
      <input
        ref={input}
        type="file"
        accept={accept}
        multiple={multiple}
        disabled={disabled}
        tabIndex={-1}
        hidden
        onChange={(event) => {
          const files = Array.from(event.currentTarget.files ?? [])
          event.currentTarget.value = ''
          if (files.length > 0) onFiles(files)
        }}
      />
    </>
  )
}
