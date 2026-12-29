import {createHash} from 'node:crypto';

export function sha1Hex(input){
  return createHash('sha1').update(input).digest('hex');
}

export function shortHash(input, len = 10){
  return sha1Hex(input).slice(0, len);
}