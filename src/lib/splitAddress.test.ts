import { expect, it } from 'vitest';
import { splitAddress } from './splitAddress';

it.each([
  ['12 Oak St, Austin, TX 78701', ['12 Oak St', 'Austin', 'TX', '78701']],
  ['12 Oak St, Apt 4, Austin, tx, 78701-1234', ['12 Oak St, Apt 4', 'Austin', 'TX', '78701-1234']],
  ['12 Oak St, San Antonio TX 78201, USA', ['12 Oak St', 'San Antonio', 'TX', '78201']],
  ['1 Oak, Austin', ['1 Oak', 'Austin', '', '']],
  ['1 Oak, Unit B', ['1 Oak, Unit B', '', '', '']],
  ['1 Oak, #4', ['1 Oak, #4', '', '', '']],
  // Nothing to tell the parts apart by: left whole.
  ['12 Oak St Austin TX 78701', ['12 Oak St Austin TX 78701', '', '', '']],
  ['78701', ['78701', '', '', '']],
  ['', ['', '', '', '']],
])('splits %j', (line, [address, city, state, zip_code]) => {
  expect(splitAddress(line)).toEqual({ address, city, state, zip_code });
});
