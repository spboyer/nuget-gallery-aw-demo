// Azure Monitor for the Agentic Workflow Factory.
// gh-aw exports spans and metrics over OTLP/HTTP to an OpenTelemetry Collector on Azure Container
// Apps, authenticated with a shared bearer token. The collector forwards to the data collection rule
// with a managed identity. See collector.yaml for why workflows don't federate with Entra directly.
//   az group create -n rg-aw-factory-monitor -l eastus2
//   az deployment group create -g rg-aw-factory-monitor -f azure-monitor/infra/main.bicep -p ingestToken=<random>
targetScope = 'resourceGroup'

param location string = resourceGroup().location
param namePrefix string = 'awfactory'
@secure()
@description('Shared bearer token gh-aw sends to the collector. Store "Bearer <token>" as the AW_OTEL_AUTHORIZATION repository secret.')
param ingestToken string
param collectorImage string = 'otel/opentelemetry-collector-contrib:0.167.0'

var monitoringMetricsPublisher = '3913510d-42f4-4e42-8a64-420c390055eb'
var tracesStream = 'Microsoft-OTLP-Traces'
var metricsStream = 'Custom-Metrics-Otel'

resource law 'Microsoft.OperationalInsights/workspaces@2023-09-01' = {
  name: '${namePrefix}-law'
  location: location
  properties: {
    sku: { name: 'PerGB2018' }
    retentionInDays: 30
  }
}

resource amw 'Microsoft.Monitor/accounts@2023-04-03' = {
  name: '${namePrefix}-amw'
  location: location
}

resource appi 'Microsoft.Insights/components@2020-02-02' = {
  name: '${namePrefix}-appi'
  location: location
  kind: 'web'
  properties: {
    Application_Type: 'web'
    WorkspaceResourceId: law.id
  }
}

resource dce 'Microsoft.Insights/dataCollectionEndpoints@2024-03-11' = {
  name: '${namePrefix}-dce'
  location: location
  properties: {
    networkAcls: { publicNetworkAccess: 'Enabled' }
  }
}

#disable-next-line BCP037
resource dcr 'Microsoft.Insights/dataCollectionRules@2024-03-11' = {
  name: '${namePrefix}-otlp-dcr'
  location: location
  properties: {
    description: 'OTLP traces, logs and metrics sent directly by gh-aw workflow runs'
    dataCollectionEndpointId: dce.id
    #disable-next-line BCP037
    references: {
      applicationInsights: [
        { resourceId: appi.id, name: 'appi' }
      ]
    }
    #disable-next-line BCP037
    directDataSources: {
      otelMetrics: [
        {
          streams: [ metricsStream ]
          enrichWithResourceAttributes: [ '*' ]
          enrichWithReference: 'appi'
          name: 'otelMetricsDirect'
        }
      ]
      otelLogs: [
        {
          streams: [ 'Microsoft-OTel-Logs' ]
          enrichWithResourceAttributes: [ '*' ]
          enrichWithReference: 'appi'
          replaceResourceIdWithReference: true
          name: 'otelLogsDirect'
        }
      ]
      otelTraces: [
        {
          streams: [ 'Microsoft-OTel-Traces-Spans', 'Microsoft-OTel-Traces-Events', 'Microsoft-OTel-Traces-Resources' ]
          enrichWithResourceAttributes: [ '*' ]
          enrichWithReference: 'appi'
          replaceResourceIdWithReference: true
          name: 'otelTracesDirect'
        }
      ]
    }
    destinations: {
      monitoringAccounts: [
        { accountResourceId: amw.id, name: 'amw' }
      ]
      logAnalytics: [
        { workspaceResourceId: law.id, name: 'law' }
      ]
    }
    dataFlows: [
      {
        streams: [ metricsStream ]
        destinations: [ 'amw' ]
      }
      {
        streams: [ 'Microsoft-OTel-Logs', 'Microsoft-OTel-Traces-Spans', 'Microsoft-OTel-Traces-Events', 'Microsoft-OTel-Traces-Resources' ]
        destinations: [ 'law' ]
      }
    ]
  }
}

resource publisher 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' = {
  name: '${namePrefix}-otel-publisher'
  location: location
}

resource publishToDcr 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(dcr.id, publisher.id, monitoringMetricsPublisher)
  scope: dcr
  properties: {
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', monitoringMetricsPublisher)
    principalId: publisher.properties.principalId
    principalType: 'ServicePrincipal'
  }
}

var dcrPath = 'datacollectionRules/${dcr.properties.immutableId}/streams'
var tracesUrl = '${dce.properties.logsIngestion.endpoint}/${dcrPath}/${tracesStream}/otlp/v1/traces'
var metricsUrl = '${dce.properties.metricsIngestion.endpoint}/${dcrPath}/${metricsStream}/otlp/v1/metrics'

// Tenant policy requires Container Apps environments to be VNet-injected.
resource collectorNsg 'Microsoft.Network/networkSecurityGroups@2024-01-01' = {
  name: '${namePrefix}-collector-nsg'
  location: location
  properties: {
    securityRules: [
      {
        name: 'allow-otlp-https-in'
        properties: {
          priority: 100
          direction: 'Inbound'
          access: 'Allow'
          protocol: 'Tcp'
          sourceAddressPrefix: 'Internet'
          sourcePortRange: '*'
          destinationAddressPrefix: '*'
          destinationPortRanges: [ '80', '443' ]
        }
      }
    ]
  }
}

resource vnet 'Microsoft.Network/virtualNetworks@2024-01-01' = {
  name: '${namePrefix}-vnet'
  location: location
  properties: {
    addressSpace: { addressPrefixes: [ '10.40.0.0/24' ] }
    subnets: [
      {
        name: 'collector'
        properties: {
          addressPrefix: '10.40.0.0/27'
          defaultOutboundAccess: false
          networkSecurityGroup: { id: collectorNsg.id }
          delegations: [
            { name: 'container-apps', properties: { serviceName: 'Microsoft.App/environments' } }
          ]
        }
      }
    ]
  }
}

resource containerEnv 'Microsoft.App/managedEnvironments@2024-03-01' = {
  name: '${namePrefix}-cae'
  location: location
  properties: {
    vnetConfiguration: {
      infrastructureSubnetId: vnet.properties.subnets[0].id
      internal: false
    }
    workloadProfiles: [
      { name: 'Consumption', workloadProfileType: 'Consumption' }
    ]
    appLogsConfiguration: {
      destination: 'log-analytics'
      logAnalyticsConfiguration: {
        customerId: law.properties.customerId
        sharedKey: law.listKeys().primarySharedKey
      }
    }
  }
}

resource collector 'Microsoft.App/containerApps@2024-03-01' = {
  name: '${namePrefix}-otelcol'
  location: location
  identity: {
    type: 'UserAssigned'
    userAssignedIdentities: { '${publisher.id}': {} }
  }
  properties: {
    managedEnvironmentId: containerEnv.id
    workloadProfileName: 'Consumption'
    configuration: {
      ingress: {
        external: true
        targetPort: 4318
        transport: 'http'
      }
      secrets: [
        { name: 'ingest-token', value: ingestToken }
      ]
    }
    template: {
      containers: [
        {
          name: 'otelcol'
          image: collectorImage
          args: [ '--config=env:OTELCOL_CONFIG' ]
          resources: { cpu: json('0.25'), memory: '0.5Gi' }
          env: [
            { name: 'OTELCOL_CONFIG', value: loadTextContent('collector.yaml') }
            { name: 'INGEST_TOKEN', secretRef: 'ingest-token' }
            { name: 'AZURE_CLIENT_ID', value: publisher.properties.clientId }
            { name: 'TRACES_URL', value: tracesUrl }
            { name: 'METRICS_URL', value: metricsUrl }
          ]
        }
      ]
      // One warm replica so the first spans of a run never wait on a cold start.
      scale: { minReplicas: 1, maxReplicas: 1 }
    }
  }
  dependsOn: [ publishToDcr ]
}

// workbook.json and aw-factory-spans.kql are generated by `node workbook.cjs build`.
resource spansFunction 'Microsoft.OperationalInsights/workspaces/savedSearches@2020-08-01' = {
  parent: law
  name: 'AwFactorySpans'
  properties: {
    category: 'Agentic Workflow Factory'
    displayName: 'AwFactorySpans'
    functionAlias: 'AwFactorySpans'
    query: loadTextContent('aw-factory-spans.kql')
    version: 2
  }
}

resource workbook 'Microsoft.Insights/workbooks@2023-06-01' = {
  name: guid(resourceGroup().id, 'aw-factory-workbook')
  location: location
  kind: 'shared'
  properties: {
    displayName: 'Agentic Workflow Factory'
    category: 'workbook'
    sourceId: law.id
    serializedData: replace(loadTextContent('workbook.json'), '__WORKSPACE_RESOURCE_ID__', law.id)
  }
  dependsOn: [ spansFunction ]
}

output AW_OTEL_COLLECTOR_URL string = 'https://${collector.properties.configuration.ingress.fqdn}'
output AZURE_MONITOR_OTLP_TRACES_URL string = tracesUrl
output AZURE_MONITOR_OTLP_METRICS_URL string = metricsUrl
output appInsightsName string = appi.name
output logAnalyticsWorkspaceId string = law.properties.customerId
output dataCollectionRuleId string = dcr.id
output workbookId string = workbook.id
