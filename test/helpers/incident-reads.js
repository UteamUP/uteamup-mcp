'use strict';

const clock = {
  name: 'uteamup_it_management_incident_clock_get',
  args: { incidentGuid: '11111111-1111-4111-8111-111111111111' },
};
const clocks = { name: 'uteamup_it_management_incident_clocks_list', args: {} };
const affected = {
  name: 'uteamup_it_management_security_affected',
  args: { cveId: 'CVE-2026-12345', page: 2, pageSize: 10 },
};
const byPart = { partGuid: '22222222-2222-4222-8222-222222222222' };

module.exports = { clock, clocks, affected, byPart };
