import { computed, markRaw, onUnmounted, ref, watch } from 'vue'
import { useConfigurationStore } from '@/stores/configuration'
import { fetchApiCall } from '@/utils/api'
import { loadImage } from '@/utils/common'
// Shared with the worker, which loads the same file from public/ with importScripts
import MidtonesStretch from '../../../../public/midtonesStretch.js'

const MAX_IMAGE_DIMENSION = 1024

function useImageScaling() {
  const configStore = useConfigurationStore()
  const rawData = ref(null)
  const zmin = ref(null)
  const zmax = ref(null)
  const imageWidth = ref(null)
  const imageHeight = ref(null)
  const imageScaleLoading = ref(false)
  const scalerReady = ref(false)
  const scaledImageUrl = ref('')
  let worker = null
  let workerProcessing = false
  let nextScale = null
  let objectUrl = ''

  // The stretch the user picked, 'zscale' or 'midtones', and their midtones settings.
  // Both are kept when the image changes.
  const scalingMode = ref('zscale')
  const midtonesSettings = ref({ ...MidtonesStretch.DEFAULTS })
  let scalePoints = null
  const midtonesMeasurements = computed(() => rawData.value?.midtones ?? null)
  const midtonesParams = computed(() => {
    const stats = midtonesMeasurements.value
    return stats ? MidtonesStretch.stretchParams(stats, stats.sky, midtonesSettings.value) : null
  })
  // Each returns null until its stretch can be drawn
  const stretchParams = {
    zscale: () => scalePoints,
    midtones: () => midtonesParams.value,
  }
  // The stretch actually drawn. Midtones needs measurements from the server; without them zscale is drawn instead.
  const activeStretch = computed(() => scalingMode.value === 'midtones' && midtonesParams.value ? 'midtones' : 'zscale')

  const imageScaleReady = computed(() => imageWidth.value && imageHeight.value && rawData.value && zmin.value != null && zmax.value != null)
  const histogram = computed(() => rawData.value.histogram)
  const bins = computed(() => rawData.value.bins)
  const maxPixelValue = computed(() => Math.pow(2, rawData.value.bitdepth) - 1)

  async function loadScaledImage(image, imageUrl) {
    resetImageScaling()
    imageScaleLoading.value = true
    await loadImageDimensions(imageUrl)
    await loadRawData(image)
    createWorker()
    imageScaleLoading.value = false
  }

  function resetImageScaling() {
    terminateWorker()
    rawData.value = null
    zmin.value = null
    zmax.value = null
    imageWidth.value = null
    imageHeight.value = null
    imageScaleLoading.value = false
    workerProcessing = false
    nextScale = null
    scalePoints = null
  }

  async function loadImageDimensions(url) {
    const img = await loadImage(url)
    imageWidth.value = Math.min(img.width, MAX_IMAGE_DIMENSION)
    imageHeight.value = Math.min(img.height, MAX_IMAGE_DIMENSION)
  }

  async function loadRawData(image) {
    const response = await fetchApiCall({
      url: configStore.datalabApiBaseUrl + 'analysis/raw-data/',
      method: 'POST',
      body: {
        basename: image.basename,
        source: image.source,
        max_size: Math.min(imageWidth.value, imageHeight.value),
      },
    })

    response.data = markRaw(response.data)
    // A white point set by hand is in this image's pixel values, so it does not carry over to the next image
    if (midtonesSettings.value.whiteValue != null) {
      midtonesSettings.value = { ...midtonesSettings.value, white: 100, whiteValue: null }
    }
    rawData.value = response
    zmin.value = response.zmin
    zmax.value = response.zmax
  }

  function createWorker() {
    worker = new Worker('drawImageWorker.js')
    const canvas = document.createElement('canvas')
    // The canvas must match the raw data's shape, which the backend resizes to a square, or the rows shear
    canvas.width = rawData.value.width
    canvas.height = rawData.value.height
    const offscreen = canvas.transferControlToOffscreen()

    worker.onmessage = handleWorkerMessage
    worker.postMessage({
      canvas: offscreen,
      imageData: JSON.parse(JSON.stringify(rawData.value)),
    }, [offscreen])
    scalerReady.value = true
    redraw()
  }

  function redraw() {
    const params = stretchParams[activeStretch.value]()
    if (!params) return

    nextScale = { stretch: activeStretch.value, params }
    processNextScale()
  }

  function updateScaling(min, max) {
    scalePoints = [min, max]
    redraw()
  }

  function setScalingMode(mode) {
    scalingMode.value = mode
    redraw()
  }

  watch(midtonesParams, redraw)

  function processNextScale() {
    if (!nextScale || workerProcessing || !worker) return

    workerProcessing = true
    worker.postMessage(nextScale)
    nextScale = null
  }

  function handleWorkerMessage(event) {
    workerProcessing = false

    if (event.data.blob) {
      updateScaledImageUrl(event.data.blob)
    }

    processNextScale()
  }

  function updateScaledImageUrl(blob) {
    if (objectUrl) {
      URL.revokeObjectURL(objectUrl)
    }

    objectUrl = URL.createObjectURL(blob)
    scaledImageUrl.value = objectUrl
  }

  function terminateWorker() {
    worker?.terminate()
    worker = null
    scalerReady.value = false

    if (objectUrl) {
      URL.revokeObjectURL(objectUrl)
      objectUrl = ''
      scaledImageUrl.value = ''
    }
  }

  onUnmounted(resetImageScaling)

  return {
    rawData,
    zmin,
    zmax,
    imageScaleLoading,
    scalerReady,
    scaledImageUrl,
    imageScaleReady,
    histogram,
    bins,
    maxPixelValue,
    loadScaledImage,
    resetImageScaling,
    updateScaling,
    scalingMode,
    activeStretch,
    midtonesSettings,
    midtonesMeasurements,
    midtonesParams,
    setScalingMode,
  }
}

export { useImageScaling }
