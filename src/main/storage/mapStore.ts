import { MapStore as SharedMapStore } from '../../shared/storage/mapStore'
import { nodeFs } from './nodeFs'

/** The library's map store on the desktop: the shared one (shared/storage) on Node's fs. */
export class MapStore extends SharedMapStore {
  constructor(root: string) {
    super(root, nodeFs)
  }
}
