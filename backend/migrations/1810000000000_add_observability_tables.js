'use strict';

module.exports = {
  up: async (queryInterface, Sequelize) => {
    const { DataTypes } = Sequelize;

    await queryInterface.createTable('anomaly_baselines', {
      id: {
        type: DataTypes.UUID,
        defaultValue: DataTypes.UUIDV4,
        primaryKey: true,
        allowNull: false,
      },
      metric_name: {
        type: DataTypes.STRING(255),
        allowNull: false,
      },
      metric_type: {
        type: DataTypes.STRING(64),
        allowNull: false,
        defaultValue: 'traffic',
      },
      service_name: {
        type: DataTypes.STRING(255),
        allowNull: true,
      },
      window_minutes: {
        type: DataTypes.INTEGER,
        allowNull: false,
        defaultValue: 60,
      },
      sample_count: {
        type: DataTypes.INTEGER,
        allowNull: false,
        defaultValue: 0,
      },
      mean_value: {
        type: DataTypes.DOUBLE,
        allowNull: true,
      },
      std_dev: {
        type: DataTypes.DOUBLE,
        allowNull: true,
      },
      min_value: {
        type: DataTypes.DOUBLE,
        allowNull: true,
      },
      max_value: {
        type: DataTypes.DOUBLE,
        allowNull: true,
      },
      p50_value: {
        type: DataTypes.DOUBLE,
        allowNull: true,
      },
      p95_value: {
        type: DataTypes.DOUBLE,
        allowNull: true,
      },
      p99_value: {
        type: DataTypes.DOUBLE,
        allowNull: true,
      },
      seasonal_factors: {
        type: DataTypes.JSONB,
        allowNull: true,
      },
      model_params: {
        type: DataTypes.JSONB,
        allowNull: true,
      },
      accuracy_score: {
        type: DataTypes.DOUBLE,
        allowNull: true,
      },
      is_active: {
        type: DataTypes.BOOLEAN,
        allowNull: false,
        defaultValue: true,
      },
      last_trained_at: {
        type: DataTypes.DATE,
        allowNull: true,
      },
      created_at: {
        type: DataTypes.DATE,
        allowNull: false,
        defaultValue: DataTypes.NOW,
      },
      updated_at: {
        type: DataTypes.DATE,
        allowNull: false,
        defaultValue: DataTypes.NOW,
      },
    });

    await queryInterface.addIndex('anomaly_baselines', ['metric_name'], {
      name: 'idx_anomaly_baselines_metric_name',
    });
    await queryInterface.addIndex('anomaly_baselines', ['metric_name', 'service_name', 'window_minutes'], {
      name: 'idx_anomaly_baselines_metric_service_window',
      unique: true,
    });
    await queryInterface.addIndex('anomaly_baselines', ['last_trained_at'], {
      name: 'idx_anomaly_baselines_last_trained_at',
    });
    await queryInterface.addIndex('anomaly_baselines', ['is_active'], {
      name: 'idx_anomaly_baselines_is_active',
    });

    await queryInterface.createTable('anomaly_detections', {
      id: {
        type: DataTypes.UUID,
        defaultValue: DataTypes.UUIDV4,
        primaryKey: true,
        allowNull: false,
      },
      baseline_id: {
        type: DataTypes.UUID,
        allowNull: true,
        references: {
          model: 'anomaly_baselines',
          key: 'id',
        },
        onUpdate: 'CASCADE',
        onDelete: 'SET NULL',
      },
      metric_name: {
        type: DataTypes.STRING(255),
        allowNull: false,
      },
      metric_type: {
        type: DataTypes.STRING(64),
        allowNull: false,
        defaultValue: 'traffic',
      },
      service_name: {
        type: DataTypes.STRING(255),
        allowNull: true,
      },
      detected_at: {
        type: DataTypes.DATE,
        allowNull: false,
        defaultValue: DataTypes.NOW,
      },
      observed_value: {
        type: DataTypes.DOUBLE,
        allowNull: false,
      },
      expected_value: {
        type: DataTypes.DOUBLE,
        allowNull: true,
      },
      deviation_score: {
        type: DataTypes.DOUBLE,
        allowNull: true,
      },
      confidence: {
        type: DataTypes.DOUBLE,
        allowNull: true,
      },
      severity: {
        type: DataTypes.STRING(32),
        allowNull: false,
        defaultValue: 'medium',
      },
      anomaly_type: {
        type: DataTypes.STRING(64),
        allowNull: true,
      },
      description: {
        type: DataTypes.TEXT,
        allowNull: true,
      },
      context: {
        type: DataTypes.JSONB,
        allowNull: true,
      },
      is_suppressed: {
        type: DataTypes.BOOLEAN,
        allowNull: false,
        defaultValue: false,
      },
      suppression_id: {
        type: DataTypes.UUID,
        allowNull: true,
      },
      alert_sent: {
        type: DataTypes.BOOLEAN,
        allowNull: false,
        defaultValue: false,
      },
      acknowledged_at: {
        type: DataTypes.DATE,
        allowNull: true,
      },
      resolved_at: {
        type: DataTypes.DATE,
        allowNull: true,
      },
      created_at: {
        type: DataTypes.DATE,
        allowNull: false,
        defaultValue: DataTypes.NOW,
      },
      updated_at: {
        type: DataTypes.DATE,
        allowNull: false,
        defaultValue: DataTypes.NOW,
      },
    });

    await queryInterface.addIndex('anomaly_detections', ['metric_name'], {
      name: 'idx_anomaly_detections_metric_name',
    });
    await queryInterface.addIndex('anomaly_detections', ['detected_at'], {
      name: 'idx_anomaly_detections_detected_at',
    });
    await queryInterface.addIndex('anomaly_detections', ['severity'], {
      name: 'idx_anomaly_detections_severity',
    });
    await queryInterface.addIndex('anomaly_detections', ['metric_name', 'detected_at'], {
      name: 'idx_anomaly_detections_metric_detected_at',
    });
    await queryInterface.addIndex('anomaly_detections', ['severity', 'detected_at'], {
      name: 'idx_anomaly_detections_severity_detected_at',
    });
    await queryInterface.addIndex('anomaly_detections', ['service_name'], {
      name: 'idx_anomaly_detections_service_name',
    });
    await queryInterface.addIndex('anomaly_detections', ['is_suppressed'], {
      name: 'idx_anomaly_detections_is_suppressed',
    });
    await queryInterface.addIndex('anomaly_detections', ['baseline_id'], {
      name: 'idx_anomaly_detections_baseline_id',
    });

    await queryInterface.createTable('alert_suppressions', {
      id: {
        type: DataTypes.UUID,
        defaultValue: DataTypes.UUIDV4,
        primaryKey: true,
        allowNull: false,
      },
      name: {
        type: DataTypes.STRING(255),
        allowNull: false,
      },
      description: {
        type: DataTypes.TEXT,
        allowNull: true,
      },
      metric_name: {
        type: DataTypes.STRING(255),
        allowNull: true,
      },
      service_name: {
        type: DataTypes.STRING(255),
        allowNull: true,
      },
      pattern: {
        type: DataTypes.JSONB,
        allowNull: true,
      },
      match_type: {
        type: DataTypes.STRING(64),
        allowNull: false,
        defaultValue: 'exact',
      },
      severity_filter: {
        type: DataTypes.STRING(32),
        allowNull: true,
      },
      starts_at: {
        type: DataTypes.DATE,
        allowNull: true,
      },
      expires_at: {
        type: DataTypes.DATE,
        allowNull: true,
      },
      is_active: {
        type: DataTypes.BOOLEAN,
        allowNull: false,
        defaultValue: true,
      },
      suppressed_count: {
        type: DataTypes.INTEGER,
        allowNull: false,
        defaultValue: 0,
      },
      created_by: {
        type: DataTypes.STRING(255),
        allowNull: true,
      },
      created_at: {
        type: DataTypes.DATE,
        allowNull: false,
        defaultValue: DataTypes.NOW,
      },
      updated_at: {
        type: DataTypes.DATE,
        allowNull: false,
        defaultValue: DataTypes.NOW,
      },
    });

    await queryInterface.addIndex('alert_suppressions', ['metric_name'], {
      name: 'idx_alert_suppressions_metric_name',
    });
    await queryInterface.addIndex('alert_suppressions', ['is_active'], {
      name: 'idx_alert_suppressions_is_active',
    });
    await queryInterface.addIndex('alert_suppressions', ['expires_at'], {
      name: 'idx_alert_suppressions_expires_at',
    });
    await queryInterface.addIndex('alert_suppressions', ['starts_at', 'expires_at'], {
      name: 'idx_alert_suppressions_time_window',
    });
    await queryInterface.addIndex('alert_suppressions', ['severity_filter'], {
      name: 'idx_alert_suppressions_severity_filter',
    });

    await queryInterface.createTable('log_insights', {
      id: {
        type: DataTypes.UUID,
        defaultValue: DataTypes.UUIDV4,
        primaryKey: true,
        allowNull: false,
      },
      insight_type: {
        type: DataTypes.STRING(64),
        allowNull: false,
      },
      category: {
        type: DataTypes.STRING(64),
        allowNull: true,
      },
      title: {
        type: DataTypes.STRING(512),
        allowNull: false,
      },
      summary: {
        type: DataTypes.TEXT,
        allowNull: true,
      },
      pattern: {
        type: DataTypes.TEXT,
        allowNull: true,
      },
      pattern_hash: {
        type: DataTypes.STRING(128),
        allowNull: true,
      },
      service_name: {
        type: DataTypes.STRING(255),
        allowNull: true,
      },
      severity: {
        type: DataTypes.STRING(32),
        allowNull: false,
        defaultValue: 'info',
      },
      occurrence_count: {
        type: DataTypes.INTEGER,
        allowNull: false,
        defaultValue: 1,
      },
      first_seen_at: {
        type: DataTypes.DATE,
        allowNull: true,
      },
      last_seen_at: {
        type: DataTypes.DATE,
        allowNull: true,
      },
      root_cause: {
        type: DataTypes.TEXT,
        allowNull: true,
      },
      recommendations: {
        type: DataTypes.JSONB,
        allowNull: true,
      },
      sample_logs: {
        type: DataTypes.JSONB,
        allowNull: true,
      },
      confidence: {
        type: DataTypes.DOUBLE,
        allowNull: true,
      },
      impact_score: {
        type: DataTypes.DOUBLE,
        allowNull: true,
      },
      status: {
        type: DataTypes.STRING(32),
        allowNull: false,
        defaultValue: 'open',
      },
      metadata: {
        type: DataTypes.JSONB,
        allowNull: true,
      },
      created_at: {
        type: DataTypes.DATE,
        allowNull: false,
        defaultValue: DataTypes.NOW,
      },
      updated_at: {
        type: DataTypes.DATE,
        allowNull: false,
        defaultValue: DataTypes.NOW,
      },
    });

    await queryInterface.addIndex('log_insights', ['insight_type'], {
      name: 'idx_log_insights_insight_type',
    });
    await queryInterface.addIndex('log_insights', ['severity'], {
      name: 'idx_log_insights_severity',
    });
    await queryInterface.addIndex('log_insights', ['service_name'], {
      name: 'idx_log_insights_service_name',
    });
    await queryInterface.addIndex('log_insights', ['pattern_hash'], {
      name: 'idx_log_insights_pattern_hash',
    });
    await queryInterface.addIndex('log_insights', ['last_seen_at'], {
      name: 'idx_log_insights_last_seen_at',
    });
    await queryInterface.addIndex('log_insights', ['first_seen_at'], {
      name: 'idx_log_insights_first_seen_at',
    });
    await queryInterface.addIndex('log_insights', ['severity', 'last_seen_at'], {
      name: 'idx_log_insights_severity_last_seen_at',
    });
    await queryInterface.addIndex('log_insights', ['status'], {
      name: 'idx_log_insights_status',
    });

    await queryInterface.createTable('trace_sampling_stats', {
      id: {
        type: DataTypes.UUID,
        defaultValue: DataTypes.UUIDV4,
        primaryKey: true,
        allowNull: false,
      },
      service_name: {
        type: DataTypes.STRING(255),
        allowNull: false,
      },
      operation_name: {
        type: DataTypes.STRING(255),
        allowNull: true,
      },
      sampling_strategy: {
        type: DataTypes.STRING(64),
        allowNull: false,
        defaultValue: 'head',
      },
      window_start: {
        type: DataTypes.DATE,
        allowNull: false,
      },
      window_end: {
        type: DataTypes.DATE,
        allowNull: false,
      },
      total_traces: {
        type: DataTypes.BIGINT,
        allowNull: false,
        defaultValue: 0,
      },
      sampled_traces: {
        type: DataTypes.BIGINT,
        allowNull: false,
        defaultValue: 0,
      },
      dropped_traces: {
        type: DataTypes.BIGINT,
        allowNull: false,
        defaultValue: 0,
      },
      error_traces: {
        type: DataTypes.BIGINT,
        allowNull: false,
        defaultValue: 0,
      },
      slow_traces: {
        type: DataTypes.BIGINT,
        allowNull: false,
        defaultValue: 0,
      },
      important_traces: {
        type: DataTypes.BIGINT,
        allowNull: false,
        defaultValue: 0,
      },
      important_traces_kept: {
        type: DataTypes.BIGINT,
        allowNull: false,
        defaultValue: 0,
      },
      sampling_rate: {
        type: DataTypes.DOUBLE,
        allowNull: true,
      },
      error_rate: {
        type: DataTypes.DOUBLE,
        allowNull: true,
      },
      avg_latency_ms: {
        type: DataTypes.DOUBLE,
        allowNull: true,
      },
      p95_latency_ms: {
        type: DataTypes.DOUBLE,
        allowNull: true,
      },
      p99_latency_ms: {
        type: DataTypes.DOUBLE,
        allowNull: true,
      },
      trace_loss_rate: {
        type: DataTypes.DOUBLE,
        allowNull: true,
      },
      estimated_storage_bytes: {
        type: DataTypes.BIGINT,
        allowNull: true,
      },
      estimated_savings_bytes: {
        type: DataTypes.BIGINT,
        allowNull: true,
      },
      metadata: {
        type: DataTypes.JSONB,
        allowNull: true,
      },
      created_at: {
        type: DataTypes.DATE,
        allowNull: false,
        defaultValue: DataTypes.NOW,
      },
      updated_at: {
        type: DataTypes.DATE,
        allowNull: false,
        defaultValue: DataTypes.NOW,
      },
    });

    await queryInterface.addIndex('trace_sampling_stats', ['service_name'], {
      name: 'idx_trace_sampling_stats_service_name',
    });
    await queryInterface.addIndex('trace_sampling_stats', ['window_start'], {
      name: 'idx_trace_sampling_stats_window_start',
    });
    await queryInterface.addIndex('trace_sampling_stats', ['window_end'], {
      name: 'idx_trace_sampling_stats_window_end',
    });
    await queryInterface.addIndex('trace_sampling_stats', ['service_name', 'window_start'], {
      name: 'idx_trace_sampling_stats_service_window_start',
    });
    await queryInterface.addIndex('trace_sampling_stats', ['sampling_strategy'], {
      name: 'idx_trace_sampling_stats_sampling_strategy',
    });
    await queryInterface.addIndex('trace_sampling_stats', ['service_name', 'operation_name', 'window_start'], {
      name: 'idx_trace_sampling_stats_service_operation_window',
    });
  },

  down: async (queryInterface) => {
    await queryInterface.dropTable('trace_sampling_stats');
    await queryInterface.dropTable('log_insights');
    await queryInterface.dropTable('alert_suppressions');
    await queryInterface.dropTable('anomaly_detections');
    await queryInterface.dropTable('anomaly_baselines');
  },
};