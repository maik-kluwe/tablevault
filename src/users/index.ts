import { Driver } from '../drivers/driver';
import { MysqlDriver } from '../drivers/mysqlDriver';
import { PgDriver } from '../drivers/pgDriver';
import { MysqlUserAdmin } from './mysqlUsers';
import { PgUserAdmin } from './pgUsers';
import { UserAdmin } from './types';
import { t } from '../i18n';

export function createUserAdmin(d: Driver): UserAdmin {
  if (d instanceof PgDriver) return new PgUserAdmin(d);
  if (d instanceof MysqlDriver) return new MysqlUserAdmin(d);
  throw new Error(t('User management is not supported for this server type.'));
}
