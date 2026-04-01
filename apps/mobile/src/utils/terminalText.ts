/**
 * Strip terminal escape sequences for display in RN (Claude Code uses CSI like ESC [ ? 2026 h).
 * CSI: ESC [ parameter-bytes (0x30–0x3f) * intermediate-bytes (0x20–0x2f) * final-byte (0x40–0x7e)
 */

const CSI_SEQ = /\u001b\[[\x30-\x3f]*[\x20-\x2f]*[\x40-\x7e]/g
const OSC_BEL = /\u001b\][^\u0007]*\u0007/g
const OSC_ST = /\u001b\][^\u001b]*\u001b\\/g

export function stripTerminalEscapes(input: string): string {
  return input
    .replace(CSI_SEQ, '')
    .replace(OSC_BEL, '')
    .replace(OSC_ST, '')
    .replace(/\u001b[\][()#%>=]/g, '')
    .replace(/\u001b./g, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '')
}

/**
 * Split raw PTY text into displayable non-empty lines.
 * Drops blank lines produced by cursor-positioning sequences.
 */
export function ptyTextToLines(cleaned: string): string[] {
  return cleaned
    .split('\n')
    .map((l) => l.trimEnd())
    .filter((l) => l.length > 0)
}
