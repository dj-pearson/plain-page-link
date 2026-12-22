-- US-706: four ready-made follow-up workflows.
--
-- Every word in a send_email step is sent to a real client in the agent's name.
-- Keep it plain and true for anybody the trigger can match: no figures, no
-- promises on the agent's behalf, nothing that depends on how long ago
-- something happened. Placeholders are the ones in PLACEHOLDERS
-- (supabase/functions/_shared/workflow-definition.ts), which all have words to
-- fall back on. workflow-templates.test.ts reads this file and checks it.
--
-- A task comes before the first email because a refused email ends the run,
-- and an enquiry should reach the agent's task list either way.
--
-- An agent gets a copy, switched off, so changing a template here never changes
-- what somebody already sends.

INSERT INTO public.workflow_templates (id, name, description, category, is_public, is_premium, nodes, edges)
VALUES
(
  '70600000-0000-4000-8000-000000000001',
  'New buyer',
  'A task to call, then three emails over a week.',
  'lead_nurture', true, false,
  $json$[
    {"id": "start", "type": "trigger", "subtype": "lead_created", "config": {"leadTypes": ["buyer"]}},
    {"id": "call", "type": "action", "subtype": "create_task",
     "config": {"title": "Call {{first_name}} about their home search", "dueInDays": 0, "priority": "high"}},
    {"id": "email-1", "type": "action", "subtype": "send_email", "config": {
      "subject": "Your home search",
      "body": "Hi {{first_name}},\n\nThanks for getting in touch about buying a home.\n\nTo point you to the right homes, it helps to know a few things:\n\n- Which areas are you looking in?\n- What is your price range?\n- When would you like to move?\n\nReply to this email with whatever you know so far.\n\n{{agent_name}}"}},
    {"id": "wait-1", "type": "delay", "subtype": "wait", "config": {"duration": 2, "unit": "days"}},
    {"id": "email-2", "type": "action", "subtype": "send_email", "config": {
      "subject": "Getting ready to buy",
      "body": "Hi {{first_name}},\n\nIf you have not spoken to a lender yet, that is a good place to start. They can tell you how much you may be able to borrow, so you know what to look at.\n\nIf you have already done that, or you are paying cash, reply and let me know.\n\nQuestions about any part of buying are welcome too.\n\n{{agent_name}}"}},
    {"id": "wait-2", "type": "delay", "subtype": "wait", "config": {"duration": 5, "unit": "days"}},
    {"id": "email-3", "type": "action", "subtype": "send_email", "config": {
      "subject": "Are you still looking?",
      "body": "Hi {{first_name}},\n\nI wanted to check in on your home search. Are you still looking?\n\nIf you are, reply and tell me what you have seen so far and what you thought of it. If your plans have changed, that is fine too.\n\n{{agent_name}}"}}
  ]$json$::jsonb,
  $json$[
    {"source": "start", "target": "call"}, {"source": "call", "target": "email-1"},
    {"source": "email-1", "target": "wait-1"}, {"source": "wait-1", "target": "email-2"},
    {"source": "email-2", "target": "wait-2"}, {"source": "wait-2", "target": "email-3"}
  ]$json$::jsonb
),
(
  '70600000-0000-4000-8000-000000000002',
  'New seller',
  'A task to call, then three emails over ten days. Starts for seller and home valuation leads.',
  'lead_nurture', true, false,
  $json$[
    {"id": "start", "type": "trigger", "subtype": "lead_created", "config": {"leadTypes": ["seller", "valuation"]}},
    {"id": "call", "type": "action", "subtype": "create_task",
     "config": {"title": "Call {{first_name}} about their home", "dueInDays": 0, "priority": "high"}},
    {"id": "email-1", "type": "action", "subtype": "send_email", "config": {
      "subject": "About your home",
      "body": "Hi {{first_name}},\n\nThanks for getting in touch about your home.\n\nBefore we talk about what it could sell for, it helps to know:\n\n- What have you updated or repaired?\n- Is there anything that needs work?\n- Do you have a date in mind for a move?\n\nReply to this email with whatever comes to mind.\n\n{{agent_name}}"}},
    {"id": "wait-1", "type": "delay", "subtype": "wait", "config": {"duration": 3, "unit": "days"}},
    {"id": "email-2", "type": "action", "subtype": "send_email", "config": {
      "subject": "If you are thinking of selling",
      "body": "Hi {{first_name}},\n\nIf you are thinking of selling, here are three things you can start on at any time:\n\n- Clear out what you no longer need\n- Fix the small things you have been putting off\n- Find the paperwork for any big repairs or upgrades\n\nIf you would like to walk through the home together and talk about price, reply with a day that suits you.\n\n{{agent_name}}"}},
    {"id": "wait-2", "type": "delay", "subtype": "wait", "config": {"duration": 7, "unit": "days"}},
    {"id": "email-3", "type": "action", "subtype": "send_email", "config": {
      "subject": "Any thoughts on selling?",
      "body": "Hi {{first_name}},\n\nI wanted to check in. Are you still thinking about selling?\n\nIf you are, reply and tell me where you are with it. If it is not the right time, that is fine too.\n\n{{agent_name}}"}}
  ]$json$::jsonb,
  $json$[
    {"source": "start", "target": "call"}, {"source": "call", "target": "email-1"},
    {"source": "email-1", "target": "wait-1"}, {"source": "wait-1", "target": "email-2"},
    {"source": "email-2", "target": "wait-2"}, {"source": "wait-2", "target": "email-3"}
  ]$json$::jsonb
),
(
  '70600000-0000-4000-8000-000000000003',
  'Open house follow-up',
  'A task for the next day, a thank-you a few hours after they sign in, and one more email three days later.',
  'open_house', true, false,
  $json$[
    {"id": "start", "type": "trigger", "subtype": "lead_created", "config": {"leadTypes": ["open_house"]}},
    {"id": "call", "type": "action", "subtype": "create_task",
     "config": {"title": "Follow up with {{first_name}} after the open house", "dueInDays": 1, "priority": "high"}},
    {"id": "wait-1", "type": "delay", "subtype": "wait", "config": {"duration": 3, "unit": "hours"}},
    {"id": "email-1", "type": "action", "subtype": "send_email", "config": {
      "subject": "Thank you for visiting {{open_house_address}}",
      "body": "Hi {{first_name}},\n\nThank you for visiting {{open_house_address}}. What did you think of the home?\n\nIf you have questions or would like to see it again, reply to this email. If it was not the right one, tell me what you are looking for.\n\nIf you already have an agent, they are welcome to contact me.\n\n{{agent_name}}"}},
    {"id": "wait-2", "type": "delay", "subtype": "wait", "config": {"duration": 3, "unit": "days"}},
    {"id": "email-2", "type": "action", "subtype": "send_email", "config": {
      "subject": "Any questions after the open house?",
      "body": "Hi {{first_name}},\n\nI wanted to see if any questions have come up since you visited {{open_house_address}}.\n\nIf you are still looking, reply and tell me the areas and price range you have in mind.\n\n{{agent_name}}"}}
  ]$json$::jsonb,
  $json$[
    {"source": "start", "target": "call"}, {"source": "call", "target": "wait-1"},
    {"source": "wait-1", "target": "email-1"}, {"source": "email-1", "target": "wait-2"},
    {"source": "wait-2", "target": "email-2"}
  ]$json$::jsonb
),
(
  '70600000-0000-4000-8000-000000000004',
  'Past client check-in',
  'Three short emails in the year after a deal closes: at one month, six months and a year.',
  'past_client', true, false,
  $json$[
    {"id": "start", "type": "trigger", "subtype": "deal_stage_changed", "config": {"side": "any", "stage": "won"}},
    {"id": "wait-1", "type": "delay", "subtype": "wait", "config": {"duration": 30, "unit": "days"}},
    {"id": "email-1", "type": "action", "subtype": "send_email", "config": {
      "subject": "How are things since closing?",
      "body": "Hi {{first_name}},\n\nI wanted to see how you are doing since closing.\n\nIf a question has come up about the paperwork or the property, reply to this email and I will help where I can.\n\n{{agent_name}}"}},
    {"id": "wait-2", "type": "delay", "subtype": "wait", "config": {"duration": 150, "unit": "days"}},
    {"id": "email-2", "type": "action", "subtype": "send_email", "config": {
      "subject": "Checking in",
      "body": "Hi {{first_name}},\n\nI hope you are well. It has been a while since we worked together, so I wanted to say hello.\n\nIf I can help with anything to do with your home, reply to this email.\n\n{{agent_name}}"}},
    {"id": "wait-3", "type": "delay", "subtype": "wait", "config": {"duration": 185, "unit": "days"}},
    {"id": "email-3", "type": "action", "subtype": "send_email", "config": {
      "subject": "Hello again",
      "body": "Hi {{first_name}},\n\nI hope things are going well for you.\n\nIf you are thinking about another move, or you are curious about prices where you live, reply and we can talk it through.\n\n{{agent_name}}"}}
  ]$json$::jsonb,
  $json$[
    {"source": "start", "target": "wait-1"}, {"source": "wait-1", "target": "email-1"},
    {"source": "email-1", "target": "wait-2"}, {"source": "wait-2", "target": "email-2"},
    {"source": "email-2", "target": "wait-3"}, {"source": "wait-3", "target": "email-3"}
  ]$json$::jsonb
)
ON CONFLICT (id) DO UPDATE SET
  name = EXCLUDED.name,
  description = EXCLUDED.description,
  category = EXCLUDED.category,
  is_public = EXCLUDED.is_public,
  is_premium = EXCLUDED.is_premium,
  nodes = EXCLUDED.nodes,
  edges = EXCLUDED.edges,
  updated_at = now();
