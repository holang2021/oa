INSERT INTO customer_grade_config
  (id, grade, label, followupMinDays, followupMaxDays, reviewDays, maxRatioPct, downgradeRule, createdAt, updatedAt)
VALUES
  ('cfg_a', 'A', '高紧迫·短期可成', 5, 7, 30, 30, '连续2次超期未跟进自动降至B；A占比超30%触发总监复审', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('cfg_b', 'B', '周期慢·中期评估', 14, 21, 60, 0, '连续2次超期未跟进自动降至C', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
  ('cfg_c', 'C', '需求一般·长期培育', 28, 42, 90, 0, '超期未跟进保持C并标记沉睡', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
ON CONFLICT(grade) DO NOTHING;
