import { checkSchemaConventions } from '@cubicecho/server-kit/testing';
import * as dbSchema from '@ethos/db/schema';

checkSchemaConventions(dbSchema, {
  legacyIds: {
    oidc_settings:
      'Where a pairing was kept before sso_providers. Only the boot move reads it, and a later migration drops it.',
  },
});
