import figma from '@figma/code-connect'
import { StatusPill } from './StatusPill'

figma.connect(StatusPill, 'https://www.figma.com/design/ayHEMsJL1BPhvTYWi1CFJs?node-id=6-6', {
  example: () => (<StatusPill status="ok">Connected</StatusPill>),
})
