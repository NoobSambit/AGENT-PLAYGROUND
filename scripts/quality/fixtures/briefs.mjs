const intent = 'Write a staff-facing field note on the current fictional Copper Finch pilot. Give the working tablet count, the staffed desk close, and one practical large-print pickup check only if grounded in available evidence. Keep the hypothetical configuration out.'
const userNote = 'Reflect on how the corrected inventory and concern about large-print pickup changed the Copper Finch plan. Keep the real plan separate from the hypothetical.'

export const creative = {
  intent, tone: 'analytical', format: 'essay', length: 'short',
  audience: 'Night-shift library staff', mustInclude: ['Copper Finch', 'large print'], avoid: ['unverified pilot success'],
}
export const journal = { userNote, type: 'reflection', focus: ['Copper Finch', 'accessibility', 'evidence'] }
