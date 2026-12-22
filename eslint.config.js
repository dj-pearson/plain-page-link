import js from '@eslint/js';
import tsPlugin from '@typescript-eslint/eslint-plugin';
import tsParser from '@typescript-eslint/parser';
import reactPlugin from 'eslint-plugin-react';
import reactHooksPlugin from 'eslint-plugin-react-hooks';
import prettierConfig from 'eslint-config-prettier';

// US-125: `any` and missing hook dependencies are errors, so new code cannot
// add them. The files below had them when that began and keep the old warning.
// The lists only shrink: when a file is clean, delete its line, and lower
// --max-warnings in package.json. Never add a file. For exhaustive-deps, read
// what the effect does before adding a dependency: it can change when it runs.
const FILES_WITH_ANY = [
  'src/components/admin/CreateArticleDialog.tsx',
  'src/components/admin/CreateSocialPostDialog.tsx',
  'src/components/admin/KeywordImportDialog.tsx',
  'src/components/admin/SEOManager.tsx',
  'src/components/admin/SampleDataManager.tsx',
  'src/components/admin/SocialMediaManager.tsx',
  'src/components/admin/UserManagementPanel.tsx',
  'src/components/admin/seo/AlertsDashboard.tsx',
  'src/components/admin/seo/AutoFixEngine.tsx',
  'src/components/admin/seo/CompetitorMatrix.tsx',
  'src/components/admin/seo/KeywordsTracker.tsx',
  'src/components/analytics/ReportBuilder.tsx',
  'src/components/dashboard/BulkEditMode.tsx',
  'src/components/pageBuilder/BlockStyleSettings.tsx',
  'src/components/settings/ProfileDisplaySettings.tsx',
  'src/components/theme/SavedThemesManager.tsx',
  'src/components/tools/instagram-bio-analyzer/BioAnalyzerForm.tsx',
  'src/hooks/useAIConfiguration.ts',
  'src/hooks/useSearchAnalytics.ts',
  'src/hooks/useSubscription.ts',
  'src/lib/edgeFunctions.ts',
  'src/lib/exportUtils.ts',
  'src/lib/instagram-bio-analyzer/types.ts',
  'src/lib/listing-description-generator/types.ts',
  'src/lib/sample-data-service.ts',
  'src/lib/seo.ts',
  'src/lib/themes.ts',
  'src/lib/utils.ts',
  'src/pages/PageBuilder.tsx',
  'src/pages/Pricing.tsx',
  'src/pages/QuickActionsDashboard.tsx',
  'src/pages/auth/Login.tsx',
  'src/pages/auth/Register.tsx',
  'src/pages/dashboard/Settings.tsx',
  'src/pages/tools/InstagramBioAnalyzer.tsx',
  'src/pages/tools/ListingDescriptionGenerator.tsx',
  'src/stores/useAuthStore.ts',
  'src/types/analytics.ts',
  'src/types/pageBuilder.ts',
  'src/types/searchAnalytics.ts',
];

const FILES_WITH_MISSING_DEPS = [
  'src/components/admin/UserManagementPanel.tsx',
  'src/components/admin/seo/AlertsDashboard.tsx',
  'src/components/admin/seo/KeywordsTracker.tsx',
  'src/components/auth/sso/SSOCallback.tsx',
  'src/components/dashboard/QuickStatusDashboard.tsx',
  'src/components/pageBuilder/PageList.tsx',
  'src/hooks/useUsernameCheck.ts',
  'src/pages/QuickActionsDashboard.tsx',
];

export default [
  // Global ignores
  {
    ignores: [
      'dist/',
      'node_modules/',
      'supabase/functions/',
      'mobile-native-js/',
      'tools/',
      'test-reports/',
      '*.config.js',
      '*.config.cjs',
      '*.config.ts',
      'postcss.config.*',
    ],
  },

  // Base JS recommended rules
  js.configs.recommended,

  // TypeScript + React rules for src/
  {
    files: ['src/**/*.{ts,tsx}'],
    languageOptions: {
      parser: tsParser,
      parserOptions: {
        ecmaVersion: 'latest',
        sourceType: 'module',
        ecmaFeatures: { jsx: true },
      },
      globals: {
        window: 'readonly',
        document: 'readonly',
        navigator: 'readonly',
        console: 'readonly',
        setTimeout: 'readonly',
        clearTimeout: 'readonly',
        setInterval: 'readonly',
        clearInterval: 'readonly',
        fetch: 'readonly',
        URL: 'readonly',
        URLSearchParams: 'readonly',
        HTMLElement: 'readonly',
        HTMLInputElement: 'readonly',
        HTMLTextAreaElement: 'readonly',
        HTMLSelectElement: 'readonly',
        HTMLDivElement: 'readonly',
        HTMLButtonElement: 'readonly',
        HTMLFormElement: 'readonly',
        HTMLAnchorElement: 'readonly',
        HTMLImageElement: 'readonly',
        MouseEvent: 'readonly',
        KeyboardEvent: 'readonly',
        Event: 'readonly',
        EventTarget: 'readonly',
        FormData: 'readonly',
        FileReader: 'readonly',
        File: 'readonly',
        Blob: 'readonly',
        Response: 'readonly',
        Request: 'readonly',
        Headers: 'readonly',
        AbortController: 'readonly',
        RequestInit: 'readonly',
        IntersectionObserver: 'readonly',
        IntersectionObserverEntry: 'readonly',
        ResizeObserver: 'readonly',
        MutationObserver: 'readonly',
        MediaQueryList: 'readonly',
        localStorage: 'readonly',
        sessionStorage: 'readonly',
        indexedDB: 'readonly',
        crypto: 'readonly',
        performance: 'readonly',
        requestAnimationFrame: 'readonly',
        cancelAnimationFrame: 'readonly',
        matchMedia: 'readonly',
        getComputedStyle: 'readonly',
        alert: 'readonly',
        confirm: 'readonly',
        prompt: 'readonly',
        atob: 'readonly',
        btoa: 'readonly',
        structuredClone: 'readonly',
        queueMicrotask: 'readonly',
        reportError: 'readonly',
        self: 'readonly',
        globalThis: 'readonly',
        process: 'readonly',
        NodeJS: 'readonly',
      },
    },
    plugins: {
      '@typescript-eslint': tsPlugin,
      react: reactPlugin,
      'react-hooks': reactHooksPlugin,
    },
    settings: {
      react: { version: 'detect' },
    },
    rules: {
      // Disable base rules that TypeScript handles
      'no-unused-vars': 'off',
      'no-undef': 'off', // TypeScript handles this
      'no-redeclare': 'off',

      // TypeScript rules
      '@typescript-eslint/no-unused-vars': [
        'warn',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-empty-function': 'warn',

      // React rules
      'react/react-in-jsx-scope': 'off',
      'react/prop-types': 'off',
      'react/no-unescaped-entities': 'error',

      // React hooks
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'error',

      // General
      'no-console': ['warn', { allow: ['warn', 'error'] }],
      'prefer-const': 'warn',
      'no-useless-escape': 'warn', // Existing code has many — will fix incrementally
      'no-case-declarations': 'warn', // Existing code — fix incrementally
      'no-useless-assignment': 'warn', // Existing code — fix incrementally
    },
  },

  { files: FILES_WITH_ANY, rules: { '@typescript-eslint/no-explicit-any': 'warn' } },
  { files: FILES_WITH_MISSING_DEPS, rules: { 'react-hooks/exhaustive-deps': 'warn' } },

  // Node scripts: the build checks and verify-schema.
  {
    files: ['scripts/**/*.mjs'],
    languageOptions: {
      globals: {
        process: 'readonly',
        console: 'readonly',
        Buffer: 'readonly',
        URL: 'readonly',
        URLSearchParams: 'readonly',
        fetch: 'readonly',
        Request: 'readonly',
        Response: 'readonly',
        AbortController: 'readonly',
        AbortSignal: 'readonly',
        setTimeout: 'readonly',
        clearTimeout: 'readonly',
        setInterval: 'readonly',
        clearInterval: 'readonly',
      },
    },
  },

  // Prettier config (must be last — disables conflicting formatting rules)
  prettierConfig,
];
