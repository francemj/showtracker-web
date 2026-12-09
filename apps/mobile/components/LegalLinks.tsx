import React from "react"
import { Linking, StyleSheet, Text, View } from "react-native"
import { useAppTheme, SANS, SANS_600 } from "../lib/theme"

// The web pages are the single source of truth for both documents, and the
// same URLs the app store listings point at.
export const SITE = "https://tracker.mfranceschini.dev"
export const PRIVACY_URL = `${SITE}/privacy`
export const TERMS_URL = `${SITE}/terms`

export function LegalLinks() {
  const t = useAppTheme()
  const link = (label: string, url: string) => (
    <Text
      style={[styles.link, { color: t.fgMuted }]}
      onPress={() => Linking.openURL(url)}
      accessibilityRole="link"
    >
      {label}
    </Text>
  )

  return (
    <View style={styles.row}>
      {link("Privacy Policy", PRIVACY_URL)}
      <Text style={[styles.sep, { color: t.fgFaint }]}>·</Text>
      {link("Terms of Service", TERMS_URL)}
    </View>
  )
}

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    justifyContent: "center",
    alignItems: "center",
    gap: 8,
  },
  link: { fontFamily: SANS_600, fontSize: 12.5, paddingVertical: 6 },
  sep: { fontFamily: SANS, fontSize: 12.5 },
})
