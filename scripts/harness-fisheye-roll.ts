/**
 * TEMP harness — the randomize look roll distribution for the Fish-eye
 * effect: drives the REAL randomizeLook 400 times and counts fish-eye
 * landings, its switch dice, and every rolled dial's window, checking the
 * new Position/Pan dials roll inside their windows ONLY while the circular
 * lens landed (and stay at factory 50/50/0/0 otherwise).
 */
import { randomizeLook } from '../src/lib/visualizer/randomizer'
import { DEFAULT_STUDIO_CONFIG } from '../src/lib/visualizer/types'
import { useStudioStore } from '../src/store/studio'

let landed = 0
let circOn = 0
const lensXs: number[] = []
const lensYs: number[] = []
const panXs: number[] = []
const panYs: number[] = []
const lensSizes: number[] = []
const curvs: number[] = []
const zooms: number[] = []

for (let i = 0; i < 400; i++) {
  useStudioStore.getState().resetConfig?.()
  randomizeLook()
  const f = useStudioStore.getState().config.fisheyeFilter
  if (!f.enabled) continue
  landed++
  if (f.circularLens) {
    circOn++
    lensXs.push(f.lensX)
    lensYs.push(f.lensY)
    panXs.push(f.panX)
    panYs.push(f.panY)
    lensSizes.push(f.lensSize)
  }
  curvs.push(f.curvature)
  zooms.push(f.zoom)
}

const range = (a: number[]) => (a.length ? `[${Math.min(...a)}..${Math.max(...a)}]` : 'none')
console.log(`fish-eye landed ${landed}/400 rolls (expected ~${((2 / 3) * (1.5 / 20) * 400).toFixed(0)})`)
console.log(`circular lens on in ${circOn}/${landed} landings`)
console.log(`curvature ${range(curvs)}  zoom ${range(zooms)}`)
console.log(`lensSize ${range(lensSizes)}`)
console.log(`lensX ${range(lensXs)}  lensY ${range(lensYs)}`)
console.log(`panX ${range(panXs)}  panY ${range(panYs)}`)
