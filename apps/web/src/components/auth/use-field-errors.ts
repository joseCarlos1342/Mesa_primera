import { useState } from 'react'

type Errors = Record<string, string>

// Una edición descarta solo el aviso de ese campo y solo para la respuesta actual.
export function useFieldErrors(response?: Errors) {
  const [edited, setEdited] = useState<Record<string, Errors>>({})
  const serverErrors = { ...response }
  for (const field of Object.keys(edited)) {
    if (edited[field] === response) delete serverErrors[field]
  }

  function clearFieldErrors(...fields: string[]) {
    if (!response) return
    setEdited(previous => {
      const next = { ...previous }
      for (const field of fields) next[field] = response
      return next
    })
  }

  return { serverErrors, clearFieldErrors }
}
