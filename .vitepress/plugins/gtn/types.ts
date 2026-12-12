// Shared types/constants for the GTN markdown transform modules.
export const BASE = '/training-material/'
export const BOX_CLASSES = [
  'hands_on', 'hands-on', 'solution', 'question', 'comment', 'tip', 'details',
  'warning', 'quote', 'agenda', 'code-in', 'code-out', 'feedback', 'matrix',
  'hidden', 'spoken', 'overview', 'footer', 'header',
]

export interface Ctx {
  fm: Record<string, any>
  vars: Record<string, any>
  includeParams: Record<string, string>
  fileDir: string
  citedKeys: string[]
  repair?: boolean
  servers?: { name: string; url: string; id: string; human?: string }[]
}

/** Evaluate the assign-expression subset used for building lists. */
