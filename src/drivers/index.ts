import { ConnectionConfig, kindOf } from '../types';
import { Driver } from './driver';
import { MysqlDriver } from './mysqlDriver';
import { PgDriver } from './pgDriver';

export function createDriver(cfg: ConnectionConfig, password: string): Driver {
  return kindOf(cfg) === 'postgres' ? new PgDriver(cfg, password) : new MysqlDriver(cfg, password);
}
