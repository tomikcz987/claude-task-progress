import type { ClientModule } from 'claude-code'

/**
 * The moving line of the settings pane in the desktop app. It turns its own
 * pages: a redraw of the whole pane would move the mark in an open menu back
 * to the first choice.
 */
const Preview: ClientModule<{ frames: string[]; ms: number }, number> = ({ frames, ms }, surface) => {
  const { Text } = surface.elements
  if (surface.state === undefined) {
    let at = 0
    surface.setState(0)
    surface.every(ms, () => surface.setState(++at))
  }
  const at = surface.isMotionReduced ? 0 : (surface.state ?? 0)
  return <Text>{frames[at % frames.length]}</Text>
}

export default Preview
