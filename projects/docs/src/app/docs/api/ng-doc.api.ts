import { type NgDocApi } from '@ng-doc/core'

const Api: NgDocApi = {
  title: 'API Reference',
  order: 9,
  scopes: [
    {
      name: 'ngx-signal-query',
      route: 'ngx-signal-query',
      // Exactly what the package exports.
      include: 'projects/ngx-signal-query/src/public-api.ts',
    },
  ],
}

export default Api
