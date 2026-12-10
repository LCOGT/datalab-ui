<script>
import { ref } from 'vue'

// Global variable allows the setting to persist when a user moves to a different image
const logScale = ref(false)
</script>
<script setup>
import Chart from 'chart.js/auto'
import { color as chartColor } from 'chart.js/helpers'
import { computed, watch, onMounted, onBeforeUnmount } from 'vue'
import { getThemeColors, DIMMED_COLOR } from '@/utils/analysisCharts.js'
import { useChartPointerDrag, rafBatch } from '@/utils/chartPointerDrag.js'
import MidtonesStretch from '../../../../public/midtonesStretch.js'

/*
  Histogram of the image with the midtones stretch curve over it, and draggable black, sky and white handles.
  Internally a pixel value is a "level": 0 is the sky and 1 is one noise sigma. The labels are in pixel values.

  The chart's x scale runs from 0 at the left end of the axis to 1 at the right, with our own ticks.
  Chart.js's logarithmic scale can't be used because the log axis counts from the left end of the axis,
  not from zero: black sits below the sky. The y scale is display brightness, 0 to 1.
*/

const props = defineProps({
  // { clip, target, white, whiteValue }
  modelValue: {
    type: Object,
    required: true
  },
  // { sky, noise, max, histograms: { shadows, log } } as measured by the server
  measurements: {
    type: Object,
    required: true
  },
  // { white, midtone } from stretchParams
  params: {
    type: Object,
    required: true
  },
})

const emit = defineEmits(['update:modelValue'])

const { CLIP_RANGE, TARGET_RANGE, mtf } = MidtonesStretch
// Room above the plot for two rows of marker labels, and the grey ramp between the plot and the tick labels
const LABEL_ROWS_HEIGHT = 36
const RAMP_GAP = 8, RAMP_HEIGHT = 12
const CURVE_POINTS = 200

const midtonesCanvas = ref(null)
let midtonesChart = null
let themeColors = null
let tickLabels = []

// The ends of the axis, in levels; the log axis ends at logEnd decades above the origin
const origin = computed(() => fromLabel(props.measurements.histograms.shadows.lo))
const linearEnd = computed(() => fromLabel(props.measurements.histograms.shadows.hi))
const logEnd = computed(() => props.measurements.histograms.log.hi)
const blackLevel = computed(() => -props.modelValue.clip)
// White, and the largest value it can be dragged to
const whiteLevel = computed(() => fromLabel(props.params.white))
const whiteLimit = computed(() => fromLabel(props.measurements.max))

const compact = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 })

function format(value, digits = 0) {
  return Number(value).toLocaleString('en-US', { maximumFractionDigits: digits })
}

function clamp(value, low, high) {
  return Math.max(low, Math.min(high, value))
}

// Display brightness, 0 to 1, of a level under the current stretch
function brightness(level) {
  const { clip } = props.modelValue
  return mtf(props.params.midtone, clamp((level + clip) / (whiteLevel.value + clip), 0, 1))
}

// The pixel value of a level, and back
function toLabel(level) {
  return props.measurements.sky + level * props.measurements.noise
}

function fromLabel(label) {
  return (label - props.measurements.sky) / props.measurements.noise
}

// Where a level falls along the axis, from 0 at the left end to 1 at the right; can be outside that range
function axisFraction(level) {
  if (!logScale.value) return (level - origin.value) / (linearEnd.value - origin.value)
  const aboveOrigin = level - origin.value
  return aboveOrigin > 0 ? Math.log10(aboveOrigin) / logEnd.value : 0
}

function fractionToLevel(fraction) {
  return logScale.value ? origin.value + 10 ** (fraction * logEnd.value) : origin.value + fraction * (linearEnd.value - origin.value)
}

function levelToPixel(chart, level) {
  return chart.scales.x.getPixelForValue(clamp(axisFraction(level), 0, 1))
}

function pixelToLevel(chart, pixelX) {
  return fractionToLevel(clamp(chart.scales.x.getValueForPixel(pixelX), 0, 1))
}

// Both histograms from the server span the axis from end to end, in equal steps along it.
// Pixels below black or above white are dimmed: they all display the same.
function histogramBars() {
  const counts = props.measurements.histograms[logScale.value ? 'log' : 'shadows'].counts
  const tallest = Math.max(1, ...counts)
  const inRange = chartColor(themeColors.primary.trim()).alpha(0.45).rgbString()
  const centers = counts.map((count, index) => (index + 0.5) / counts.length)
  return {
    data: counts.map((count, index) => ({ x: centers[index], y: count / tallest })),
    colors: centers.map((center) => {
      const level = fractionToLevel(center)
      return level < blackLevel.value || level > whiteLevel.value ? DIMMED_COLOR : inRange
    }),
  }
}

function curvePoints() {
  return Array.from({ length: CURVE_POINTS + 1 }, (unused, index) => {
    const fraction = index / CURVE_POINTS
    return { x: fraction, y: brightness(fractionToLevel(fraction)) }
  })
}

// Ticks at least 48 pixels apart: round steps on the linear axis, 1-1.5-2-3-5-7 per decade on the log axis
function buildTicks(axis) {
  const candidates = []
  if (logScale.value) {
    for (let power = -1; power <= 9; power++) {
      [1, 1.5, 2, 3, 5, 7].forEach((multiple) => candidates.push(multiple * 10 ** power))
    }
  } else {
    const low = toLabel(origin.value), high = toLabel(linearEnd.value)
    const raw = (high - low) / 6
    const magnitude = 10 ** Math.floor(Math.log10(raw))
    const step = [1, 2, 5, 10].map((multiple) => multiple * magnitude).find((candidate) => candidate >= raw)
    // Adding 0 turns a first tick of -0 into 0
    for (let label = Math.ceil(low / step) * step + 0; label <= high; label += step) candidates.push(label)
  }
  let lastPixel = -Infinity
  const kept = candidates.filter((label) => {
    const fraction = axisFraction(fromLabel(label))
    const pixel = fraction * axis.width
    if (fraction <= 0 || fraction > 1 || pixel < 16 || pixel > axis.width - 16 || pixel - lastPixel < 48) return false
    lastPixel = pixel
    return true
  })
  tickLabels = kept.map((label) => logScale.value ? compact.format(label) : format(label))
  axis.ticks = kept.map((label) => ({ value: axisFraction(fromLabel(label)) }))
}

// Custom additions that we don't get with chart.js out of the box: the grey ramp, the black, sky and white
// markers with their labels, and the handles
const markersPlugin = {
  id: 'midtonesMarkers',
  afterDatasetsDraw(chart) {
    const { ctx, chartArea, scales } = chart
    const rampTop = chartArea.bottom + RAMP_GAP
    const blackX = levelToPixel(chart, blackLevel.value), skyX = levelToPixel(chart, 0), whiteX = levelToPixel(chart, whiteLevel.value)
    const whiteOffScale = axisFraction(whiteLevel.value) > 1
    const targetY = scales.y.getPixelForValue(props.modelValue.target)

    ctx.save()
    ctx.font = `12px ${Chart.defaults.font.family}`

    // The greys the curve gives, under the same axis
    for (let pixelX = chartArea.left; pixelX < chartArea.right; pixelX++) {
      const grey = Math.floor(brightness(pixelToLevel(chart, pixelX + 0.5)) * 255)
      ctx.fillStyle = `rgb(${grey},${grey},${grey})`
      ctx.fillRect(pixelX, rampTop, 1.5, RAMP_HEIGHT)
    }
    ctx.fillStyle = themeColors.text
    ctx.textAlign = 'right'
    ctx.textBaseline = 'middle'
    ctx.fillText('counts', chartArea.left - 8, rampTop + RAMP_HEIGHT + 13)

    // Markers: black and white end at their handles on the ramp, the sky at its handle on the curve
    const line = (fromX, fromY, toX, toY, dash = []) => {
      ctx.setLineDash(dash)
      ctx.beginPath()
      ctx.moveTo(fromX, fromY)
      ctx.lineTo(toX, toY)
      ctx.stroke()
    }
    ctx.strokeStyle = themeColors.text
    ctx.lineWidth = 1
    ctx.globalAlpha = 0.7
    line(blackX, chartArea.top, blackX, rampTop)
    line(skyX, chartArea.top, skyX, chartArea.bottom, [4, 4])
    if (!whiteOffScale) line(whiteX, chartArea.top, whiteX, rampTop)
    line(chartArea.left, targetY, skyX, targetY, [4, 4])
    ctx.globalAlpha = 1

    // Each label sits beside its marker, on the lower of two rows unless it would run into another label
    const placed = []
    const place = (text, pixelX, preferLeft) => {
      const textWidth = ctx.measureText(text).width
      const sides = [[pixelX - 4 - textWidth, 'right', pixelX - 4], [pixelX + 4, 'left', pixelX + 4]]
      if (!preferLeft) sides.reverse()
      for (let row = 0; row < 2; row++) {
        for (const [start, align, anchor] of sides) {
          const collides = placed.some((box) => box.row === row && start < box.end + 6 && start + textWidth > box.start - 6)
          if (start < 0 || start + textWidth > chart.width || collides) continue
          placed.push({ row, start, end: start + textWidth })
          ctx.textAlign = align
          ctx.fillText(text, anchor, chartArea.top - 8 - 14 * row)
          return
        }
      }
    }
    ctx.textBaseline = 'alphabetic'
    place('black ' + format(toLabel(blackLevel.value)), blackX, true)
    place(`sky ${format(props.measurements.sky)} → ${format(props.modelValue.target * 100, 1)}%`, skyX, false)
    place(`white ${format(props.params.white)}${whiteOffScale ? ' →' : ''}`, whiteX, true)

    const handle = (pixelX, pixelY) => {
      ctx.fillStyle = themeColors.background
      ctx.beginPath()
      ctx.arc(pixelX, pixelY, 7, 0, 2 * Math.PI)
      ctx.fill()
      ctx.fillStyle = themeColors.secondary
      ctx.beginPath()
      ctx.arc(pixelX, pixelY, 5, 0, 2 * Math.PI)
      ctx.fill()
    }
    handle(blackX, rampTop + RAMP_HEIGHT / 2)
    handle(whiteX, rampTop + RAMP_HEIGHT / 2)
    handle(skyX, targetY)
    ctx.restore()
  }
}

// Which handle is under the pointer: the sky's dot on the curve, or black or white on the grey ramp
function handleAt({ pixelX, pixelY }) {
  const { chartArea, scales } = midtonesChart
  const targetY = scales.y.getPixelForValue(props.modelValue.target)
  if (Math.hypot(pixelX - levelToPixel(midtonesChart, 0), pixelY - targetY) < 10) return 'target'
  if (pixelY < chartArea.top || pixelY > chartArea.bottom + RAMP_GAP + RAMP_HEIGHT + 6) return null
  if (Math.abs(pixelX - levelToPixel(midtonesChart, blackLevel.value)) < 8) return 'black'
  return Math.abs(pixelX - levelToPixel(midtonesChart, whiteLevel.value)) < 8 ? 'white' : null
}

let dragging = null
const scheduleEmit = rafBatch((settings) => emit('update:modelValue', settings))

function onDrag({ pixelX, pixelY }) {
  const settings = { ...props.modelValue }
  if (dragging === 'black') {
    settings.clip = Math.round(clamp(-pixelToLevel(midtonesChart, pixelX), ...CLIP_RANGE) * 10) / 10
  } else if (dragging === 'target') {
    settings.target = Math.round(clamp(midtonesChart.scales.y.getValueForPixel(pixelY), ...TARGET_RANGE) * 200) / 200
  } else if (pixelX >= midtonesChart.chartArea.right - 3) {
    // The right end of the axis is the brightest pixel, or beyond it: back to the default
    settings.white = 100
    settings.whiteValue = null
  } else {
    // A white set by hand is kept in pixel values
    settings.whiteValue = Math.round(toLabel(clamp(pixelToLevel(midtonesChart, pixelX), 5, whiteLimit.value)))
  }
  scheduleEmit(settings)
}

const { attach: attachDrag, detach: detachDrag } = useChartPointerDrag({
  chart: () => midtonesChart,
  onDown: (point) => {
    dragging = handleAt(point)
    return !!dragging
  },
  onDrag,
  onHover: (point) => {
    const hovered = handleAt(point)
    return hovered === 'target' ? 'ns-resize' : hovered ? 'ew-resize' : 'default'
  },
  onUp: () => { dragging = null },
})

function updateChart() {
  const bars = histogramBars()
  midtonesChart.data.datasets[0].data = curvePoints()
  midtonesChart.data.datasets[1].data = bars.data
  midtonesChart.data.datasets[1].backgroundColor = bars.colors
  midtonesChart.update()
}

function createChart() {
  themeColors = getThemeColors()
  const bars = histogramBars()
  const faint = chartColor(themeColors.text.trim()).alpha(0.12).rgbString()

  midtonesChart = new Chart(midtonesCanvas.value, {
    data: {
      datasets: [{
        type: 'line',
        data: curvePoints(),
        borderColor: themeColors.primary,
        borderWidth: 2,
        pointRadius: 0,
        clip: 2,
      }, {
        type: 'bar',
        data: bars.data,
        backgroundColor: bars.colors,
        barPercentage: 1.0,
        categoryPercentage: 1.0,
      }]
    },
    plugins: [markersPlugin],
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: false,
      // The pointer is handled by useChartPointerDrag
      events: [],
      layout: { padding: { top: LABEL_ROWS_HEIGHT, right: 12 } },
      scales: {
        x: {
          type: 'linear',
          min: 0,
          max: 1,
          // Chart.js adds empty space at both ends of an axis that has bars on it. Turned off so the curve
          // and the grey ramp reach the edges.
          offset: false,
          afterBuildTicks: buildTicks,
          border: { display: false },
          ticks: {
            color: themeColors.text,
            callback: (value, index) => tickLabels[index],
            padding: RAMP_GAP + RAMP_HEIGHT + 6,
            maxRotation: 0,
            autoSkip: false,
          },
          grid: { display: false, drawTicks: false }
        },
        y: {
          min: 0,
          max: 1,
          // Wide enough for the "counts" label under it
          afterFit: (axis) => { axis.width = 46 },
          border: { display: false },
          ticks: { color: themeColors.text, stepSize: 0.5, callback: (value) => `${value * 100}%` },
          grid: { color: faint, drawTicks: false }
        }
      },
      plugins: {
        legend: { display: false },
        tooltip: { enabled: false }
      }
    }
  })
}

watch([() => props.measurements, () => props.params, () => props.modelValue, logScale], () => {
  if (midtonesChart) {
    updateChart()
  }
})

onMounted(() => {
  createChart()
  attachDrag()
})

onBeforeUnmount(() => {
  detachDrag()
  midtonesChart?.destroy()
  midtonesChart = null
})

</script>
<template>
  <div class="midtones-chart">
    <div class="chart-header">
      <v-checkbox
        v-model="logScale"
        label="Log scale"
        color="var(--primary-interactive)"
        density="compact"
        hide-details
      />
    </div>
    <div class="midtones-plot-wrapper">
      <canvas
        ref="midtonesCanvas"
        class="midtones-plot"
        role="img"
        aria-label="Histogram of the image's pixel values with the stretch curve drawn over it, and handles for the black point, the sky level and the white point"
      />
    </div>
  </div>
</template>
<style scoped>
.chart-header {
  display: flex;
  justify-content: flex-end;
}
.midtones-plot-wrapper {
  position: relative;
  width: 100%;
  height: 252px;
}
.midtones-plot {
  width: 100% !important;
  height: 100% !important;
  touch-action: none;
}
</style>
