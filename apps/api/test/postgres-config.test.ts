import assert from 'node:assert/strict';
import {test} from 'node:test';
import {postgresConfig} from '../src/postgres-config.js';
test('private PostgreSQL CA retains certificate validation without URL override',()=>{
 const ca='-----BEGIN CERTIFICATE-----\nfixture\n-----END CERTIFICATE-----';
 const config=postgresConfig('postgresql://user:fixture@db.example/db?sslmode=verify-full&application_name=pixie',ca);
 assert.deepEqual(config.ssl,{ca,rejectUnauthorized:true});
 assert.equal(new URL(config.connectionString!).searchParams.has('sslmode'),false);
 assert.equal(new URL(config.connectionString!).searchParams.get('application_name'),'pixie');
 assert.throws(()=>postgresConfig('postgresql://db.example/db?sslmode=disable',ca),/conflicts/);
 assert.throws(()=>postgresConfig('postgresql://db.example/db','invalid'),/PEM/);
 assert.equal(postgresConfig('postgresql://localhost/db').ssl,undefined);
});
