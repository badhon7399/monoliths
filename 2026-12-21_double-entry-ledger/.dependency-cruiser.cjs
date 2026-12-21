/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: 'no-cross-module-internal-imports',
      severity: 'error',
      comment:
        'Modules may only import from another module via its public index.ts barrel file, never its internal folders (api/application/domain/infrastructure).',
      from: {
        path: '^src/modules/([^/]+)/',
      },
      to: {
        path: '^src/modules/(?!$1/)[^/]+/(?!index\\.(ts|js)$)',
      },
    },
    {
      name: 'no-shared-to-modules',
      severity: 'error',
      comment: 'src/shared must remain module-agnostic and never import from src/modules.',
      from: {
        path: '^src/shared/',
      },
      to: {
        path: '^src/modules/',
      },
    },
    {
      name: 'no-domain-to-outer-layers',
      severity: 'error',
      comment:
        'Domain layer must remain pure and never depend on api, application, or infrastructure layers.',
      from: {
        path: '^src/modules/([^/]+)/domain/',
      },
      to: {
        path: '^src/modules/[^/]+/(api|application|infrastructure)/',
      },
    },
    {
      name: 'no-circular',
      severity: 'error',
      comment: 'Circular dependencies between source files are forbidden.',
      from: {},
      to: {
        circular: true,
      },
    },
  ],
  options: {
    doNotFollow: {
      path: 'node_modules',
    },
    tsPreCompilationDeps: true,
    tsConfig: {
      fileName: 'tsconfig.json',
    },
    enhancedResolveOptions: {
      exportsFields: ['exports'],
      conditionNames: ['import', 'require', 'node', 'default'],
      extensions: ['.ts', '.js', '.json'],
    },
    reporterOptions: {
      dot: {
        collapsePattern: 'node_modules/(@[^/]+/[^/]+|[^/]+)',
      },
    },
  },
};
