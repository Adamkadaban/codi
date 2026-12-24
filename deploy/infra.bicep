// Everything that outlives the container: storage, the key vault, the app's identity and the wake-up endpoint.

param location string = resourceGroup().location
@minLength(5)
@maxLength(16)
param suffix string
param operatorObjectId string
param createRegistry bool

@description('Makes the season key and the submission ledger impossible to erase for 90 days. The app requires it outside the demo.')
param protectVault bool

@description('First day of the month the budget starts in; Azure does not allow changing it later.')
param budgetStart string
param monthlyBudgetUsd int = 30

var tags = { project: 'codi' }
var appGroupName = 'cd-app'
var roles = {
  blobDataContributor: 'ba92f5b4-2d11-453d-a403-e96b0029c9fe'
  acrPull: '7f951dda-4ed3-4680-a7ca-43fe172d538d'
}

resource identity 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' = {
  name: 'cd-app'
  location: location
  tags: tags
}

resource portalIdentity 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' = if (createRegistry) {
  name: 'cd-portal'
  location: location
  tags: tags
}

resource storage 'Microsoft.Storage/storageAccounts@2023-05-01' = {
  name: 'cd${suffix}'
  location: location
  tags: tags
  kind: 'StorageV2'
  sku: { name: 'Standard_LRS' }
  properties: {
    allowSharedKeyAccess: false
    allowBlobPublicAccess: true // only for the released documents and the wake-up page
    minimumTlsVersion: 'TLS1_2'
    supportsHttpsTrafficOnly: true
  }

  resource blobs 'blobServices' = {
    name: 'default'
    properties: {
      deleteRetentionPolicy: { enabled: true, days: 14 }
    }

    resource sealed 'containers' = {
      name: 'sealed'
    }

    resource released 'containers' = {
      name: 'released'
      properties: { publicAccess: 'Blob' }
    }

    resource site 'containers' = {
      name: 'site'
      properties: { publicAccess: 'Blob' }
    }

    resource status 'containers' = {
      name: 'status'
      properties: { publicAccess: 'Blob' }
    }
  }
}

resource appCanUseSealed 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(storage.id, identity.id, 'sealed')
  scope: storage::blobs::sealed
  properties: {
    principalId: identity.properties.principalId
    principalType: 'ServicePrincipal'
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', roles.blobDataContributor)
  }
}

resource appCanUseReleased 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(storage.id, identity.id, 'released')
  scope: storage::blobs::released
  properties: {
    principalId: identity.properties.principalId
    principalType: 'ServicePrincipal'
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', roles.blobDataContributor)
  }
}

resource operatorCanPublishWakePage 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(storage.id, operatorObjectId, 'site')
  scope: storage::blobs::site
  properties: {
    principalId: operatorObjectId
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', roles.blobDataContributor)
  }
}

resource vault 'Microsoft.KeyVault/vaults@2023-07-01' = {
  name: 'cd-${suffix}'
  location: location
  tags: tags
  properties: {
    tenantId: subscription().tenantId
    sku: { family: 'A', name: 'premium' } // secure key release needs HSM-backed keys
    enableRbacAuthorization: true
    enableSoftDelete: true
    softDeleteRetentionInDays: protectVault ? 90 : 7
    enablePurgeProtection: protectVault ? true : null
  }
}

// The submission ledger consists of secrets, because their versions are permanent records. The app can add keys
// and records, but not disable, delete or purge any.
resource useVault 'Microsoft.Authorization/roleDefinitions@2022-04-01' = {
  name: guid(resourceGroup().id, 'use-vault')
  properties: {
    roleName: 'Use the Codi vault (${resourceGroup().name})'
    description: 'Lets the app create and unwrap its season key and add records to the submission ledger.'
    assignableScopes: [resourceGroup().id]
    permissions: [
      {
        dataActions: [
          'Microsoft.KeyVault/vaults/keys/read'
          'Microsoft.KeyVault/vaults/keys/import/action'
          'Microsoft.KeyVault/vaults/keys/release/action'
          'Microsoft.KeyVault/vaults/secrets/readMetadata/action'
          'Microsoft.KeyVault/vaults/secrets/getSecret/action'
          'Microsoft.KeyVault/vaults/secrets/setSecret/action'
        ]
      }
    ]
  }
}

resource appCanUseVault 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(vault.id, identity.id, 'vault')
  scope: vault
  properties: {
    principalId: identity.properties.principalId
    principalType: 'ServicePrincipal'
    roleDefinitionId: useVault.id
  }
}

resource registry 'Microsoft.ContainerRegistry/registries@2023-07-01' = if (createRegistry) {
  name: 'cd${suffix}'
  location: location
  tags: tags
  sku: { name: 'Basic' }
}

resource appCanPull 'Microsoft.Authorization/roleAssignments@2022-04-01' = if (createRegistry) {
  name: guid(resourceGroup().id, identity.id, 'pull')
  scope: registry
  properties: {
    principalId: identity.properties.principalId
    principalType: 'ServicePrincipal'
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', roles.acrPull)
  }
}

resource portalCanPull 'Microsoft.Authorization/roleAssignments@2022-04-01' = if (createRegistry) {
  name: guid(resourceGroup().id, portalIdentity.id, 'pull')
  scope: registry
  properties: {
    principalId: portalIdentity!.properties.principalId
    principalType: 'ServicePrincipal'
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', roles.acrPull)
  }
}

var appGroupUrl = '${environment().resourceManager}subscriptions/${subscription().subscriptionId}/resourceGroups/${resourceGroup().name}/providers/Microsoft.ContainerInstance/containerGroups/${appGroupName}'
var appState = '@body(\'look\')?[\'properties\']?[\'instanceView\']?[\'state\']'
var containerState = '@body(\'look\')?[\'properties\']?[\'containers\']?[0]?[\'properties\']?[\'instanceView\']?[\'currentState\']?[\'state\']'
var wakeIdentity = { type: 'ManagedServiceIdentity', audience: environment().resourceManager }

// Starts the app unless it is on already, and leaves its state in a file for the wake-up page, because Azure
// doesn't limit parallel runs of a workflow that answers directly. The group counts as running long before its
// container does.
resource wake 'Microsoft.Logic/workflows@2019-05-01' = {
  name: 'cd-wake'
  location: location
  tags: tags
  identity: { type: 'SystemAssigned' }
  properties: {
    state: 'Enabled'
    definition: {
      '$schema': 'https://schema.management.azure.com/providers/Microsoft.Logic/schemas/2016-06-01/workflowdefinition.json#'
      contentVersion: '1.0.0.0'
      triggers: {
        request: {
          type: 'Request'
          kind: 'Http'
          inputs: { method: 'POST' }
          runtimeConfiguration: { concurrency: { runs: 2, maximumWaitingRuns: 5 } }
        }
      }
      actions: {
        look: {
          type: 'Http'
          inputs: { method: 'GET', uri: '${appGroupUrl}?api-version=2023-05-01', authentication: wakeIdentity }
          runAfter: {}
        }
        startIfStopped: {
          type: 'If'
          expression: { not: { or: [{ equals: [appState, 'Running'] }, { equals: [appState, 'Pending'] }] } }
          actions: {
            start: {
              type: 'Http'
              inputs: { method: 'POST', uri: '${appGroupUrl}/start?api-version=2023-05-01', authentication: wakeIdentity }
            }
          }
          runAfter: { look: ['Succeeded'] }
        }
        publishState: {
          type: 'Http'
          inputs: {
            method: 'PUT'
            uri: '${storage.properties.primaryEndpoints.blob}status/state.json'
            headers: {
              'Content-Type': 'application/json'
              'x-ms-blob-type': 'BlockBlob'
              'x-ms-blob-cache-control': 'no-store'
              'x-ms-version': '2023-11-03'
            }
            body: { state: containerState, at: '@{utcNow()}' }
            authentication: { type: 'ManagedServiceIdentity', audience: 'https://storage.azure.com/' }
          }
          runAfter: { startIfStopped: ['Succeeded', 'Failed'] }
        }
        // Anyone can call this and every run costs money, so each one keeps its place for a while.
        slowDown: {
          type: 'Wait'
          inputs: { interval: { count: 10, unit: 'Second' } }
          runAfter: { publishState: ['Succeeded', 'Failed'] }
        }
      }
    }
  }
}

resource startOnly 'Microsoft.Authorization/roleDefinitions@2022-04-01' = {
  name: guid(resourceGroup().id, 'start-container-groups')
  properties: {
    roleName: 'Start container groups (${resourceGroup().name})'
    description: 'Lets the public wake-up endpoint start the app, and nothing else.'
    assignableScopes: [resourceGroup().id]
    permissions: [
      {
        actions: [
          'Microsoft.ContainerInstance/containerGroups/read'
          'Microsoft.ContainerInstance/containerGroups/start/action'
        ]
      }
    ]
  }
}

resource wakeCanStart 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(resourceGroup().id, wake.id, 'start')
  properties: {
    principalId: wake.identity.principalId
    principalType: 'ServicePrincipal'
    roleDefinitionId: startOnly.id
  }
}

resource wakeCanPublishState 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(storage.id, wake.id, 'status')
  scope: storage::blobs::status
  properties: {
    principalId: wake.identity.principalId
    principalType: 'ServicePrincipal'
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', roles.blobDataContributor)
  }
}

resource budget 'Microsoft.Consumption/budgets@2023-11-01' = {
  name: 'cd-monthly'
  properties: {
    category: 'Cost'
    amount: monthlyBudgetUsd
    timeGrain: 'Monthly'
    timePeriod: { startDate: budgetStart }
    notifications: {
      half: {
        enabled: true
        operator: 'GreaterThan'
        threshold: 50
        contactEmails: []
        contactRoles: ['Owner']
      }
      forecastOver: {
        enabled: true
        operator: 'GreaterThan'
        threshold: 100
        thresholdType: 'Forecasted'
        contactEmails: []
        contactRoles: ['Owner']
      }
    }
  }
}

output storageAccount string = storage.name
output vaultName string = vault.name
output identityId string = identity.id
output portalIdentityId string = createRegistry ? portalIdentity.id : ''
output identityClientId string = identity.properties.clientId
