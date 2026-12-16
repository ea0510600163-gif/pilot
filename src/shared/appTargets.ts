export const PLATFORMS = ['ios', 'android', 'windows', 'web'] as const
export const BUNDLE_ID = /^[A-Za-z][A-Za-z0-9-]*(\.[A-Za-z][A-Za-z0-9-]*)+$/
export const PACKAGE_NAME = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/

export type Tier = 'detected' | 'partial' | 'none'

export function detectAppTargets(files: string[], pkg: { dependencies?: unknown; devDependencies?: unknown; main?: unknown }) {
  const has = (re: RegExp) => files.some((f) => re.test(f))
  const first = (re: RegExp) => files.find((f) => re.test(f))
  const depNames = (d: unknown): string[] => (d && typeof d === 'object' && !Array.isArray(d) ? Object.keys(d) : [])
  const pkgDeps = new Set([...depNames(pkg.dependencies), ...depNames(pkg.devDependencies)])
  const pubspecPath = first(/(^|\/)pubspec\.yaml$/)
  const flutter = !!pubspecPath
  const capacitorDep = pkgDeps.has('@capacitor/core')
  const capacitorCfg = has(/(^|\/)capacitor\.config\.[a-z]+$/)
  const reactNative = pkgDeps.has('react-native')
  const expo = pkgDeps.has('expo')
  const electronDep = pkgDeps.has('electron')
  const tauriConf = first(/(^|\/)src-tauri\/tauri\.conf\.json$/)
  const main = typeof pkg.main === 'string' ? pkg.main.replace(/\\/g, '/').replace(/^\.\//, '') : ''
  const electronMain = main ? files.find(f => f === main) : undefined
  const electronEntry = electronMain ?? first(/(^|\/)electron\/main\.[a-z]+$/)
  const stackLabel = flutter
    ? 'Flutter'
    : capacitorDep || capacitorCfg
      ? 'Capacitor'
      : expo
        ? 'Expo / React Native'
        : reactNative
          ? 'React Native'
          : ''

  const iosStrong = first(/(^|\/)ios\/Podfile$/) ?? first(/(^|\/)ios\/Runner\//) ?? first(/(^|\/)ios\/App\/App\//) ?? first(/(^|\/)ios\/[^/]+\.xcodeproj\//)
  const androidStrong = first(/(^|\/)android\/app\/build\.gradle(\.kts)?$/) ?? first(/(^|\/)android\/build\.gradle(\.kts)?$/)
  const windowsStrong = tauriConf ?? first(/(^|\/)windows\/CMakeLists\.txt$/) ?? first(/(^|\/)windows\/[^/]+\.(sln|vcxproj)$/) ?? (electronDep && electronEntry ? electronEntry : undefined)
  const webRootIndex = files.includes('index.html') ? 'index.html' : undefined
  const flutterWebIndex = flutter ? files.find((f) => /(^|\/)web\/index\.html$/.test(f)) : undefined
  const webStrong = webRootIndex ?? flutterWebIndex

  const tierOf = (strong: string | undefined, weak: boolean): Tier => (strong ? 'detected' : weak ? 'partial' : 'none')
  const iosTier = tierOf(iosStrong, flutter || capacitorDep || capacitorCfg || reactNative || expo || has(/(^|\/)ios\//))
  const androidTier = tierOf(androidStrong, flutter || capacitorDep || capacitorCfg || reactNative || expo || has(/(^|\/)android\//))
  const windowsTier = tierOf(windowsStrong, electronDep || has(/(^|\/)src-tauri\//) || (flutter && has(/(^|\/)windows\//)))
  const webTier = tierOf(webStrong, pkgDeps.has('vite') || capacitorDep || has(/\/index\.html$/))

  return {
    pkgDeps, pubspecPath, flutter, capacitorDep, capacitorCfg, reactNative, expo, electronDep, tauriConf, stackLabel,
    tiers: {
      ios: { tier: iosTier, evidence: iosStrong },
      android: { tier: androidTier, evidence: androidStrong },
      windows: { tier: windowsTier, evidence: windowsStrong },
      web: { tier: webTier, evidence: webStrong }
    }
  }
}
