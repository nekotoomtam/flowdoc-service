import {readFileSync} from 'node:fs';
import {deserialize} from 'node:v8';
import {validateTemplate} from '@flowdoc/core';

// Trusted parent, same Node executable. No database access or client-supplied hash.
const result=validateTemplate(deserialize(readFileSync(0)));
if(result.ok)process.stdout.write(result.value.fingerprint);
