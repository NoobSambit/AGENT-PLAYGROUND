// Use measured input tokens when replaying a captured request. Live callers
// estimate the fully assembled messages, including template delimiters.
export function requestBudget(context, input, reserve) {
  const margin = 128
  return { context, input, reserve, margin, fits: input + reserve + margin <= context }
}

export function estimateMessages(messages) {
  return messages.reduce((total, { role, content }) => {
    const ascii = content.match(/[\x00-\x7f]/g)?.length ?? 0
    return total + 16 + role.length + Math.ceil(ascii / 3) + Buffer.byteLength(content) - ascii
  }, 16)
}
