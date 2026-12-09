<script>
import { ref } from 'vue'

// Global variable allows the setting to persist when a user moves to a different image
const logScale = ref(false)
</script>
<script setup>
import { computed, onMounted, onUnmounted, watch } from 'vue'
import MidtonesStretch from '../../../../public/midtonesStretch.js'

// Histogram of the image with the midtones stretch curve over it, and draggable black, sky and white handles.
// Internally x is in "levels": 0 is the sky and 1 is one noise sigma. The labels are in pixel values.
// The log axis counts from the left end of the axis, not from zero, because black sits below the sky.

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
// Layout in CSS pixels, top to bottom: two rows for the marker labels, the plot, the grey ramp, the ticks
const LEFT = 46, RIGHT = 12, HEIGHT = 252
const PLOT_TOP = 36, PLOT_HEIGHT = 170, RAMP_TOP = 214, RAMP_HEIGHT = 12

const canvas = ref(null)
let plotWidth = 300
let dragging = null
let resizeObserver = null
// Width of the last drawing, and the animation frame a redraw is waiting for
let drawnWidth = 0
let pendingFrame = 0

// The ends of the axis, in levels; the log axis ends at logEnd decades above the origin
const origin = computed(() => fromLabel(props.measurements.histograms.shadows.lo))
const linearEnd = computed(() => fromLabel(props.measurements.histograms.shadows.hi))
const logEnd = computed(() => props.measurements.histograms.log.hi)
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

// Where a level falls along the axis, from 0 at the left end to 1 at the right;
// can be outside that range
function axisFraction(level) {
  if (!logScale.value) return (level - origin.value) / (linearEnd.value - origin.value)
  const aboveOrigin = level - origin.value
  return aboveOrigin > 0 ? Math.log10(aboveOrigin) / logEnd.value : 0
}

function levelToX(level) {
  return LEFT + clamp(axisFraction(level), 0, 1) * plotWidth
}

function xToLevel(x) {
  const fraction = clamp((x - LEFT) / plotWidth, 0, 1)
  return logScale.value ? origin.value + 10 ** (fraction * logEnd.value) : origin.value + fraction * (linearEnd.value - origin.value)
}

// Both histograms from the server span the axis from end to end, in equal steps along it
const histogram = computed(() => props.measurements.histograms[logScale.value ? 'log' : 'shadows'].counts)

// Tick labels at least 48 pixels apart: round steps on the linear axis, 1-1.5-2-3-5-7 per decade on the log axis
function ticks() {
  let candidates = []
  if (logScale.value) {
    for (let power = -1; power <= 9; power++) {
      [1, 1.5, 2, 3, 5, 7].forEach((multiple) => candidates.push(multiple * 10 ** power))
    }
  } else {
    const low = toLabel(origin.value), high = toLabel(linearEnd.value)
    const raw = (high - low) / 6
    const magnitude = 10 ** Math.floor(Math.log10(raw))
    const step = [1, 2, 5, 10].map((multiple) => multiple * magnitude).find((candidate) => candidate >= raw)
    for (let label = Math.ceil(low / step) * step; label <= high; label += step) candidates.push(label)
  }
  let lastX = -Infinity
  return candidates.filter((label) => {
    const fraction = axisFraction(fromLabel(label))
    const x = levelToX(fromLabel(label))
    if (fraction <= 0 || fraction > 1 || x < LEFT + 16 || x > LEFT + plotWidth - 16 || x - lastX < 48) return false
    lastX = x
    return true
  })
}

function colors() {
  const style = getComputedStyle(canvas.value)
  const read = (name, fallback) => style.getPropertyValue(name).trim() || fallback
  return {
    text: read('--text', '#f5f5f5'),
    muted: read('--disabled-text', '#8e8e8e'),
    surface: read('--card-background', '#2a2e39'),
    series: read('--primary-interactive', '#57b0e8'),
    handle: read('--secondary-interactive', '#e88f3c'),
    font: style.fontFamily,
  }
}

function draw() {
  const element = canvas.value
  if (!element) return

  const width = element.parentElement.clientWidth
  const ratio = window.devicePixelRatio || 1
  // The canvas is laid out by its wrapper (see the styles), so its pixel size never changes the page's layout
  element.width = width * ratio
  element.height = HEIGHT * ratio
  drawnWidth = width
  plotWidth = Math.max(50, width - LEFT - RIGHT)

  const context = element.getContext('2d')
  const color = colors()
  const black = -props.modelValue.clip, white = whiteLevel.value
  const right = LEFT + plotWidth
  const plotBottom = PLOT_TOP + PLOT_HEIGHT
  const brightnessY = (level) => PLOT_TOP + PLOT_HEIGHT * (1 - level)
  context.setTransform(ratio, 0, 0, ratio, 0, 0)
  context.clearRect(0, 0, width, HEIGHT)
  context.font = '12px ' + color.font
  context.textBaseline = 'alphabetic'

  const line = (x0, y0, x1, y1, alpha = 1, dash = []) => {
    context.save()
    context.globalAlpha = alpha
    context.strokeStyle = color.text
    context.lineWidth = 1
    context.setLineDash(dash)
    context.beginPath()
    context.moveTo(x0, y0)
    context.lineTo(x1, y1)
    context.stroke()
    context.restore()
  }
  const horizontal = (x0, x1, y, alpha, dash) => line(x0, Math.round(y) + 0.5, x1, Math.round(y) + 0.5, alpha, dash)
  const vertical = (x, y0, y1, alpha, dash) => line(Math.round(x) + 0.5, y0, Math.round(x) + 0.5, y1, alpha, dash)
  const label = (text, x, y, align = 'left', fill = color.text) => {
    context.fillStyle = fill
    context.textAlign = align
    context.fillText(text, x, y)
  }
  const handle = (x, y) => {
    context.fillStyle = color.surface
    context.beginPath()
    context.arc(x, y, 7, 0, 2 * Math.PI)
    context.fill()
    context.fillStyle = color.handle
    context.beginPath()
    context.arc(x, y, 5, 0, 2 * Math.PI)
    context.fill()
  }

  // Brightness scale: three lines are enough to read the curve against
  ;[0, 0.5, 1].forEach((level) => {
    horizontal(LEFT, right, brightnessY(level), level ? 0.12 : 0.4)
    context.textBaseline = 'middle'
    label(Math.round(level * 100) + '%', LEFT - 8, brightnessY(level), 'right', color.muted)
    context.textBaseline = 'alphabetic'
  })

  // Histogram behind the curve. Pixels below black or above white are fainter: they all display the same.
  const barWidth = plotWidth / histogram.value.length
  const tallest = Math.max(1, ...histogram.value)
  context.save()
  histogram.value.forEach((count, index) => {
    const level = xToLevel(LEFT + (index + 0.5) * barWidth)
    const barHeight = count / tallest * PLOT_HEIGHT
    const clipped = level < black || level > white
    context.globalAlpha = clipped ? 0.3 : 0.45
    context.fillStyle = clipped ? color.muted : color.series
    context.fillRect(LEFT + index * barWidth, plotBottom - barHeight, Math.max(1, barWidth - 0.5), barHeight)
  })
  context.restore()

  // The greys the curve gives, under the same axis
  for (let x = 0; x < plotWidth; x++) {
    const level = Math.floor(brightness(xToLevel(LEFT + x + 0.5)) * 255)
    context.fillStyle = `rgb(${level},${level},${level})`
    context.fillRect(LEFT + x, RAMP_TOP, 1.5, RAMP_HEIGHT)
  }
  context.globalAlpha = 0.5
  context.strokeStyle = color.muted
  context.strokeRect(LEFT + 0.5, RAMP_TOP + 0.5, plotWidth - 1, RAMP_HEIGHT - 1)
  context.globalAlpha = 1

  ticks().forEach((tick) => {
    const x = levelToX(fromLabel(tick))
    vertical(x, RAMP_TOP + RAMP_HEIGHT, RAMP_TOP + RAMP_HEIGHT + 4, 0.4)
    label(logScale.value ? compact.format(tick) : format(tick), x, RAMP_TOP + RAMP_HEIGHT + 18, 'center', color.muted)
  })
  label('counts', LEFT - 8, RAMP_TOP + RAMP_HEIGHT + 18, 'right', color.muted)

  // Markers: black and white end at their handles on the ramp, the sky at its handle on the curve
  const blackX = levelToX(black), skyX = levelToX(0), whiteX = levelToX(white)
  const whiteOffScale = axisFraction(white) > 1
  const targetY = brightnessY(props.modelValue.target)
  vertical(blackX, PLOT_TOP, RAMP_TOP, 0.7)
  vertical(skyX, PLOT_TOP, plotBottom, 0.7, [4, 4])
  if (!whiteOffScale) vertical(whiteX, PLOT_TOP, RAMP_TOP, 0.7)
  horizontal(LEFT, skyX, targetY, 0.7, [4, 4])

  context.strokeStyle = color.series
  context.lineWidth = 2
  context.lineJoin = 'round'
  context.beginPath()
  for (let x = 0; x <= plotWidth; x++) {
    const y = brightnessY(brightness(xToLevel(LEFT + x)))
    if (x) context.lineTo(LEFT + x, y)
    else context.moveTo(LEFT + x, y)
  }
  context.stroke()

  // Each label sits beside its marker, on the lower of two rows unless it would run into another label
  const placed = []
  const place = (text, x, preferLeft) => {
    const textWidth = context.measureText(text).width
    const sides = [[x - 4 - textWidth, 'right', x - 4], [x + 4, 'left', x + 4]]
    if (!preferLeft) sides.reverse()
    for (let rowIndex = 0; rowIndex < 2; rowIndex++) {
      for (const [start, align, anchor] of sides) {
        const collides = placed.some((box) => box.row === rowIndex && start < box.end + 6 && start + textWidth > box.start - 6)
        if (start < 0 || start + textWidth > width || collides) continue
        placed.push({ row: rowIndex, start, end: start + textWidth })
        label(text, anchor, PLOT_TOP - 8 - 14 * rowIndex, align)
        return
      }
    }
  }
  const name = (level) => format(toLabel(level))
  place('black ' + name(black), blackX, true)
  place(`sky ${name(0)} → ${format(props.modelValue.target * 100, 1)}%`, skyX, false)
  place(`white ${name(white)}${whiteOffScale ? ' →' : ''}`, whiteX, true)

  handle(blackX, RAMP_TOP + RAMP_HEIGHT / 2)
  handle(whiteX, RAMP_TOP + RAMP_HEIGHT / 2)
  handle(skyX, targetY)
}

function pointerPosition(event) {
  const bounds = canvas.value.getBoundingClientRect()
  return { x: event.clientX - bounds.left, y: event.clientY - bounds.top }
}

// Which handle is under the pointer: the sky's dot on the curve, or black or white on the grey ramp
function handleAt(event) {
  const { x, y } = pointerPosition(event)
  const targetY = PLOT_TOP + PLOT_HEIGHT * (1 - props.modelValue.target)
  if (Math.hypot(x - levelToX(0), y - targetY) < 10) return 'target'
  if (y < PLOT_TOP || y > RAMP_TOP + RAMP_HEIGHT + 6) return null
  if (Math.abs(x - levelToX(-props.modelValue.clip)) < 8) return 'black'
  return Math.abs(x - levelToX(whiteLevel.value)) < 8 ? 'white' : null
}

function onPointerDown(event) {
  dragging = handleAt(event)
  if (dragging) canvas.value.setPointerCapture(event.pointerId)
}

function onPointerUp() {
  dragging = null
}

function onPointerMove(event) {
  if (!dragging) {
    const hovered = handleAt(event)
    canvas.value.style.cursor = hovered === 'target' ? 'ns-resize' : hovered ? 'ew-resize' : 'default'
    return
  }

  const { x, y } = pointerPosition(event)
  const settings = { ...props.modelValue }
  if (dragging === 'black') {
    settings.clip = Math.round(clamp(-xToLevel(x), ...CLIP_RANGE) * 10) / 10
  } else if (dragging === 'target') {
    settings.target = Math.round(clamp(1 - (y - PLOT_TOP) / PLOT_HEIGHT, ...TARGET_RANGE) * 200) / 200
  } else if (x >= LEFT + plotWidth - 3) {
    // The right end of the axis is the brightest pixel, or beyond it: back to the default
    settings.white = 100
    settings.whiteValue = null
  } else {
    // A white set by hand is kept in pixel values
    settings.whiteValue = Math.round(toLabel(clamp(xToLevel(x), 5, whiteLimit.value)))
  }
  emit('update:modelValue', settings)
}

watch([() => props.measurements, () => props.params, () => props.modelValue, logScale], draw)

onMounted(() => {
  // Redraw only when the width really changed, and in the next frame: drawing inside the observer's own
  // callback can resize what it observes, which the browser reports as a ResizeObserver loop error
  resizeObserver = new ResizeObserver(() => {
    if (canvas.value?.parentElement.clientWidth === drawnWidth) return
    cancelAnimationFrame(pendingFrame)
    pendingFrame = requestAnimationFrame(draw)
  })
  resizeObserver.observe(canvas.value.parentElement)
  draw()
})

onUnmounted(() => {
  resizeObserver?.disconnect()
  cancelAnimationFrame(pendingFrame)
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
    <div
      class="chart-canvas"
      :style="{ height: HEIGHT + 'px' }"
    >
      <canvas
        ref="canvas"
        role="img"
        aria-label="Histogram of the image's pixel values with the stretch curve drawn over it, and handles for the black point, the sky level and the white point"
        @pointerdown="onPointerDown"
        @pointermove="onPointerMove"
        @pointerup="onPointerUp"
        @pointercancel="onPointerUp"
      />
    </div>
  </div>
</template>
<style scoped>
.chart-header {
  display: flex;
  justify-content: flex-end;
}
/* The wrapper sets the chart's size and the canvas is positioned to fill it.
   Left in the normal layout, the canvas's own pixel width would stretch the panel. */
.chart-canvas {
  position: relative;
  width: 100%;
}
.chart-canvas canvas {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  touch-action: none;
}
</style>
