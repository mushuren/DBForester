export async function runPasswordReset<T>(
 values:{name:string;password:string},
 execute:(command:Record<string,unknown>)=>Promise<T>
):Promise<T> {
 if(!values.name.trim())throw new Error('请输入用户名');
 if(!values.password)throw new Error('重置密码必须填写新密码');
 // Construct a fresh command: user roles and other form attributes are never copied.
 return execute({updateUser:values.name,pwd:values.password});
}
