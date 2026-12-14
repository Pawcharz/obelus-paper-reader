import { PaperStore as SharedPaperStore } from '../../shared/storage/paperStore'
import { nodeFs } from './nodeFs'

export { metaFromData, sideNoteFromText } from '../../shared/storage/paperStore'
export type { NewPaper } from '../../shared/storage/paperStore'

/** The library's paper store on the desktop: the shared one (shared/storage) on Node's fs. */
export class PaperStore extends SharedPaperStore {
  constructor(root: string) {
    super(root, nodeFs)
  }
}
