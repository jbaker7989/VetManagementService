import { authorityContract } from './authority.test.js';
import { sqliteFactory } from './sqliteFactory.js';
authorityContract('SQLite', sqliteFactory);
