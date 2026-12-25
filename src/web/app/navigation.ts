export const overview = {key:'overview',label:'实例概览'} as const;
export const sections = [
  {label:'数据管理',pages:[
    {key:'databases',label:'数据库与集合'},
    {key:'documents',label:'文档工作台'},
    {key:'indexes',label:'索引管理'},
  ]},
  {label:'数据迁移',pages:[
    {key:'gridfs',label:'GridFS 文件'},
    {key:'tools',label:'官方工具与任务'},
  ]},
  {label:'实例运维',pages:[
    {key:'principals',label:'用户与角色'},
    {key:'cluster',label:'集群与诊断'},
  ]},
  {label:'高级操作',pages:[
    {key:'catalog',label:'命令目录'},
    {key:'sessions',label:'会话与订阅'},
  ]},
] as const;

export function systemItems(admin:boolean) {
  return ([
    {key:'connections',label:'连接管理',admin:false},
    {key:'team',label:'团队与授权',admin:true},
    {key:'audit',label:'操作审计',admin:true},
    {key:'settings',label:'设置',admin:false},
  ] as const).filter(item=>admin || !item.admin);
}
export type MainPage = typeof overview | typeof sections[number]['pages'][number];
