// The stand-in CPTC portal, for demo deployments only.

param location string = resourceGroup().location
param image string
param registryServer string
param identityId string
param dnsLabel string

resource portal 'Microsoft.ContainerInstance/containerGroups@2023-05-01' = {
  name: 'cd-portal'
  location: location
  tags: { project: 'codi' }
  identity: {
    type: 'UserAssigned'
    userAssignedIdentities: { '${identityId}': {} }
  }
  properties: {
    osType: 'Linux'
    restartPolicy: 'Never'
    imageRegistryCredentials: [{ server: registryServer, identity: identityId }]
    ipAddress: {
      type: 'Public'
      dnsNameLabel: dnsLabel
      ports: [{ port: 80, protocol: 'TCP' }]
    }
    containers: [
      {
        name: 'portal'
        properties: {
          image: image
          ports: [{ port: 80, protocol: 'TCP' }]
          resources: { requests: { cpu: 1, memoryInGB: 1 } }
        }
      }
    ]
  }
}

output fqdn string = portal.properties.ipAddress.fqdn
