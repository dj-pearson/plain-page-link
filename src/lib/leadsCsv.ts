// The columns of the Leads page's CSV export, loaded when an agent exports.
//
// exportToCSV quotes any cell containing a comma, quote or newline. The
// hand-rolled version this replaced quoted only `message`, so a lead named
// "Smith, John" split into two columns in Excel and shifted every field
// after it. It also exported every lead rather than the filtered set
// (US-104).
import { describeLeadOrigin } from '@/lib/leadAttribution';
import type { Lead } from '@/types/lead';

export function leadsCsv(leads: Lead[]) {
  return {
    title: 'Leads',
    headers: [
      'Name',
      'Email',
      'Phone',
      'Type',
      'Status',
      'Source',
      // The form's own label ('contact_form') answers a different question
      // from the campaign that produced the lead, so both are exported
      // (US-189). An agent reconciling ad spend needs the campaign columns
      // in the same sheet as the leads.
      'Channel',
      'Campaign',
      'Medium',
      'Referred By',
      'Device',
      'Message',
      'Created At',
      'First Responded At',
    ],
    rows: leads.map((lead) => {
      const origin = describeLeadOrigin(lead);
      return [
        lead.name,
        lead.email ?? '',
        lead.phone ?? '',
        lead.lead_type ?? '',
        lead.status ?? '',
        lead.source ?? '',
        origin.label,
        lead.utm_campaign ?? '',
        lead.utm_medium ?? '',
        origin.referrerHost ?? '',
        lead.device ?? '',
        lead.message ?? '',
        lead.created_at ? new Date(lead.created_at).toLocaleDateString() : '',
        lead.first_responded_at ? new Date(lead.first_responded_at).toLocaleString() : '',
      ];
    }),
  };
}
