<script setup>
import { computed } from 'vue'
import MidtonesStretch from '../../../../public/midtonesStretch.js'
import MidtonesChart from './MidtonesChart.vue'

// Chart, sliders and white point for the midtones stretch. The settings are relative to the image's own
// measurements (noise sigmas, fraction of full scale, percentile), so they carry over to another image.

const props = defineProps({
  // { clip, target, white, whiteValue }
  modelValue: {
    type: Object,
    required: true
  },
  // { noise, sky, max, whites, histograms } as measured by the server
  measurements: {
    type: Object,
    required: true
  },
  // { black, white, midtone, valid } calculated from the measurements and settings
  params: {
    type: Object,
    required: true
  },
})

const emit = defineEmits(['update:modelValue'])

const HAND_SET = 'hand'

const whiteItems = computed(() => {
  const items = MidtonesStretch.WHITE_PERCENTILES.map((percentile) => ({
    title: percentile >= 100 ? 'Brightest pixel' : `${percentile}th percentile`,
    value: percentile,
  }))
  // Only listed while the white handle of the chart has been dragged
  if (props.modelValue.whiteValue != null) {
    items.push({ title: 'Set by hand', value: HAND_SET })
  }
  return items
})

const whiteSelection = computed(() => props.modelValue.whiteValue != null ? HAND_SET : props.modelValue.white)

const isDefault = computed(() => Object.keys(MidtonesStretch.DEFAULTS).every(
  (key) => props.modelValue[key] === MidtonesStretch.DEFAULTS[key]
))

const readout = computed(() => {
  const { black, white, midtone } = props.params
  // The midtone is the fraction of the way from black to white that is displayed as 50% grey
  const midGrey = black + midtone * (white - black)
  return [
    { label: 'Black', value: black },
    { label: 'Sky', value: props.measurements.sky },
    { label: 'Mid-grey', value: midGrey },
    { label: 'White', value: white },
  ]
})

function formatNumber(value) {
  return Number(value).toLocaleString('en-US', { maximumFractionDigits: 0 })
}

function set(key, value) {
  emit('update:modelValue', { ...props.modelValue, [key]: Number(value) })
}

function setWhite(selection) {
  if (selection === HAND_SET) return
  emit('update:modelValue', { ...props.modelValue, white: Number(selection), whiteValue: null })
}

function reset() {
  emit('update:modelValue', { ...MidtonesStretch.DEFAULTS })
}

</script>
<template>
  <div class="midtones-controls d-flex flex-column ga-3 ma-2">
    <midtones-chart
      v-if="params.valid && measurements.histograms"
      :model-value="modelValue"
      :measurements="measurements"
      :params="params"
      @update:model-value="emit('update:modelValue', $event)"
    />
    <div>
      <div class="control-row">
        <span>Shadows clip</span>
        <span class="control-value">{{ modelValue.clip.toFixed(1) }} σ below sky</span>
      </div>
      <v-slider
        :model-value="modelValue.clip"
        :min="MidtonesStretch.CLIP_RANGE[0]"
        :max="MidtonesStretch.CLIP_RANGE[1]"
        :step="0.1"
        color="var(--primary-interactive)"
        thumb-color="var(--secondary-interactive)"
        hide-details
        @update:model-value="set('clip', $event)"
      />
    </div>
    <div>
      <div class="control-row">
        <span>Target background</span>
        <span class="control-value">{{ modelValue.target.toFixed(3) }} of full scale</span>
      </div>
      <v-slider
        :model-value="modelValue.target"
        :min="MidtonesStretch.TARGET_RANGE[0]"
        :max="MidtonesStretch.TARGET_RANGE[1]"
        :step="0.005"
        color="var(--primary-interactive)"
        thumb-color="var(--secondary-interactive)"
        hide-details
        @update:model-value="set('target', $event)"
      />
    </div>
    <div class="d-flex ga-2 align-center">
      <v-select
        :model-value="whiteSelection"
        :items="whiteItems"
        label="White point"
        density="compact"
        variant="solo-filled"
        bg-color="var(--card-background)"
        hide-details
        @update:model-value="setWhite"
      />
      <v-btn
        color="var(--primary-interactive)"
        prepend-icon="mdi-refresh"
        text="Auto"
        rounded="lg"
        :disabled="isDefault"
        @click="reset"
      />
    </div>
    <div class="readout">
      <div
        v-for="item in readout"
        :key="item.label"
        class="readout-item"
      >
        <span class="readout-label">{{ item.label }}</span>
        <span>
          {{ formatNumber(item.value) }}
          <span class="readout-unit">counts</span>
        </span>
      </div>
    </div>
    <div
      v-if="!params.valid"
      class="readout-label"
    >
      No stretch: the measured noise is zero or white is not above black.
    </div>
  </div>
</template>
<style scoped>
.control-row {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
}
.control-value {
  font-variant-numeric: tabular-nums;
  color: var(--disabled-text);
}
.readout {
  display: flex;
  flex-wrap: wrap;
  gap: 0.25rem 1.5rem;
  font-variant-numeric: tabular-nums;
}
.readout-item {
  display: flex;
  flex-direction: column;
}
.readout-unit {
  font-size: 0.8rem;
  color: var(--disabled-text);
}
.readout-label {
  font-size: 0.8rem;
  font-weight: 700;
  color: var(--disabled-text);
  text-transform: uppercase;
  letter-spacing: 0.04em;
}
</style>
