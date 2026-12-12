<script setup lang="ts">
import DefaultTheme from 'vitepress/theme'
import { useData } from 'vitepress'
import { computed } from 'vue'
import TutorialHeader from './components/TutorialHeader.vue'
import TutorialFooter from './components/TutorialFooter.vue'
import ContributorGrid from './components/ContributorGrid.vue'
import EventHeader from './components/EventHeader.vue'
import FaqHeader from './components/FaqHeader.vue'
import PathwayHeader from './components/PathwayHeader.vue'
import PathwaySections from './components/PathwaySections.vue'
import NewsPostHeader from './components/NewsPostHeader.vue'
import RichFooter from './components/RichFooter.vue'

const { Layout } = DefaultTheme
const { frontmatter } = useData()

const gl = computed(() => String((frontmatter.value as any).gtn_layout || (frontmatter.value as any).layout || ''))
const isTutorial = computed(() => gl.value === 'tutorial_hands_on' || gl.value === 'tutorial')
const isHallOfFame = computed(() => gl.value === 'hall-of-fame')
const isEvent = computed(() => gl.value.startsWith('event'))
const isFaq = computed(() => gl.value === 'faq' || gl.value === 'faq-page')
const isPathway = computed(() => gl.value === 'learning-pathway')
const isNews = computed(() => gl.value === 'news')
</script>

<template>
  <Layout>
    <template v-if="isTutorial" #doc-before>
      <TutorialHeader />
    </template>
    <template v-else-if="isEvent" #doc-before>
      <EventHeader />
    </template>
    <template v-else-if="isFaq" #doc-before>
      <FaqHeader />
    </template>
    <template v-else-if="isPathway" #doc-before>
      <PathwayHeader />
    </template>
    <template v-else-if="isNews" #doc-before>
      <NewsPostHeader />
    </template>
    <template v-if="isHallOfFame" #doc-before>
      <ContributorGrid />
    </template>

    <template v-if="isTutorial" #doc-after>
      <TutorialFooter />
    </template>
    <template v-else-if="isPathway" #doc-after>
      <PathwaySections />
    </template>

    <template #layout-bottom>
      <RichFooter />
    </template>
  </Layout>
</template>
