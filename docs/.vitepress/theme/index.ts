import { defineComponent, h, nextTick, watch } from 'vue'
import { inBrowser, useData, type Theme } from 'vitepress'
import DefaultTheme from 'vitepress/theme'
import './custom.css'

export default {
  extends: DefaultTheme,
  Layout: defineComponent({
    setup() {
      const { isDark } = useData()

      if (inBrowser) {
        watch(
          isDark,
          async (dark) => {
            await nextTick()
            document
              .querySelector('meta[name="theme-color"]')
              ?.setAttribute('content', dark ? '#1b1b1f' : '#ffffff')
          },
          { immediate: true, flush: 'post' },
        )
      }

      return () => h(DefaultTheme.Layout)
    },
  }),
} satisfies Theme
